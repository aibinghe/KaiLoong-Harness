import './fluxBotAvatar.css'

const RADIUS = 36.8
const INK = 'fluxbot-ink'

/** FluxBot: a clean monochrome orb with tall capsule eyes and its own motion cadence. */
export function fluxBotAvatar(id: string): string {
  return `<span class="fluxbot-avatar" data-fluxbot-avatar="${id}" aria-hidden="true"><svg viewBox="0 0 80 80" focusable="false"><defs><clipPath id="${id}-clip"><circle cx="40" cy="40" r="${RADIUS}"/></clipPath></defs><g class="${INK}"><circle data-bot-head cx="40" cy="40" r="${RADIUS}"/></g><g class="fluxbot-cutout" clip-path="url(#${id}-clip)"><path data-bot-eye="0" d="${eyePath(0,0,0,0,1,0)}"/><path data-bot-eye="1" d="${eyePath(1,0,0,0,1,0)}"/></g></svg></span>`
}

type Point = [number, number]
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const ease = (t: number) => t*t*(3-2*t)
const mix = (a:number,b:number,t:number) => a+(b-a)*t

/** Rotate a facial outline on the orb so its perspective stays coherent. */
function project(points: Point[], yaw: number, pitch: number, roll: number): string {
  return points.map(([x,y],i)=>{
    const z=Math.sqrt(Math.max(.02,1-x*x-y*y))
    const rx=x*Math.cos(yaw)+z*Math.sin(yaw)
    const rz=-x*Math.sin(yaw)+z*Math.cos(yaw)
    const ry=y*Math.cos(pitch)-rz*Math.sin(pitch)
    const px=rx*Math.cos(roll)-ry*Math.sin(roll)
    const py=rx*Math.sin(roll)+ry*Math.cos(roll)
    return `${i?'L':'M'}${(40+px*RADIUS).toFixed(2)} ${(40-py*RADIUS).toFixed(2)}`
  }).join('')+'Z'
}

function eyePath(side: number, yaw: number, pitch: number, roll: number, open: number, happy: number): string {
  const points: Point[]=[]
  for(let i=0;i<64;i++){
    const a=i/64*Math.PI*2,cos=Math.cos(a),sin=Math.sin(a)
    const x=.13*cos
    const y=(.285*Math.sign(sin)+.13*sin)*open
    const happyY=.055+.09*(1-cos*cos)+sin*.032
    points.push([(side===0?-.315346:.315346)+x,mix(y,happyY,happy)])
  }
  return project(points,yaw,pitch,roll)
}

interface Spring { value:number; velocity:number }
function spring(value:number): Spring {return {value,velocity:0}}
function advance(s:Spring,target:number,dt:number){
  const steps=Math.max(1,Math.ceil(dt*120)),step=dt/steps
  for(let i=0;i<steps;i++){s.velocity+=((target-s.value)*150-s.velocity*22)*step;s.value+=s.velocity*step}
}

const IDLE: Array<[number,number,number,number]> = [
  [0,0,0,0],[3.2,0,0,0],[3.9,.16,-.05,.025],[4.8,.16,-.05,.025],
  [5.5,0,0,0],[9.1,0,0,0],[9.8,-.12,.07,-.025],[10.7,-.12,.07,-.025],
  [11.4,0,0,0],[18,0,0,0],
]
function idlePose(time:number): [number,number,number]{
  const phase=time%18
  const index=IDLE.findIndex((entry,i)=>i>0&&phase<=entry[0])
  const from=IDLE[Math.max(0,index-1)],to=IDLE[Math.max(1,index)]
  const t=ease(clamp((phase-from[0])/(to[0]-from[0]),0,1))
  return [mix(from[1],to[1],t),mix(from[2],to[2],t),mix(from[3],to[3],t)]
}

/** Stable SVG nodes and one visibility-aware clock; no GPU renderer or external animation runtime. */
export function mountFluxBotAvatars(host: HTMLElement, toggle: HTMLButtonElement) {
  const avatar=host.querySelector<HTMLElement>('.fluxbot-avatar')!
  const eyes=Array.from(avatar.querySelectorAll<SVGPathElement>('[data-bot-eye]'))
  const media=window.matchMedia('(prefers-reduced-motion: reduce)')
  const yaw=spring(0),pitch=spring(0),roll=spring(0),thought=spring(0),joy=spring(0)
  let disposed=false,visible=!host.hidden,thinking=false,attentive=false,gazeX=0,gazeY=0
  let frame=0,lastTick=0,lastPaint=0,elapsed=0,celebrateUntil=0
  let pointer: Point | undefined
  const updateGaze = () => {
    if (!pointer || media.matches || !visible) return
    const rect = avatar.getBoundingClientRect()
    if (!rect.width) return
    const reach = rect.width * 2.5
    gazeX = clamp((pointer[0] - rect.left - rect.width / 2) / reach, -1, 1)
    gazeY = clamp(-(pointer[1] - rect.top - rect.height / 2) / reach, -1, 1)
    attentive = true
    avatar.dataset.gaze = `${gazeX.toFixed(3)},${gazeY.toFixed(3)}`
  }
  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    pointer = [event.clientX, event.clientY]
    updateGaze()
  }
  const paint=(dt:number)=>{
    const reduced=media.matches
    const rest=idlePose(elapsed)
    const happy=!thinking&&performance.now()<celebrateUntil
    // Last pointer direction persists. Idle motion is quieter once the user has our attention.
    const idleWeight=attentive?.3:1
    const targets=[rest[0]*idleWeight+gazeX*.20,rest[1]*idleWeight-gazeY*.15,rest[2]*idleWeight]
    if(reduced){yaw.value=pitch.value=roll.value=0;thought.value=thinking?1:0;joy.value=0}
    else{advance(yaw,targets[0],dt);advance(pitch,targets[1],dt);advance(roll,targets[2],dt);advance(thought,thinking?1:0,dt);advance(joy,happy?1:0,dt)}
    const m=clamp(thought.value,0,1)
    const blinkPhase=elapsed%9.4
    const blink=reduced?0:[2.8,6.7,6.94].reduce((sum,at)=>sum+Math.exp(-Math.pow((blinkPhase-at)/.065,2)),0)
    eyes.forEach((eye,i)=>{
      const pulse=reduced?0:(.5+.5*Math.sin(elapsed*2.4-i*.9))*.22*m
      const open=clamp((1-blink)*(1-pulse),.045,1)
      eye.setAttribute('d',eyePath(i,yaw.value,pitch.value,roll.value,open,clamp(joy.value,0,1)))
    })
    avatar.dataset.state=thinking?'thinking':happy?'happy':attentive?'curious':'idle'
    avatar.dataset.phase=elapsed.toFixed(2)
  }
  const tick=(now:number)=>{
    frame=0
    if(disposed||!visible||document.hidden||media.matches)return
    const dt=Math.min(.05,(now-lastTick)/1000);lastTick=now;elapsed+=dt
    if(now-lastPaint>=1000/60){paint(Math.min(.05,(now-lastPaint)/1000));lastPaint=now}
    frame=requestAnimationFrame(tick)
  }
  const sync=()=>{
    cancelAnimationFrame(frame);frame=0
    const running=visible&&!document.hidden&&!media.matches&&!disposed
    avatar.dataset.motion=running?'running':'paused'
    if(media.matches)paint(0)
    else paint(1/60)
    if(running){lastTick=performance.now();frame=requestAnimationFrame(tick)}
  }
  const onVisibility=()=>{updateGaze();sync()}
  window.addEventListener('pointermove',onPointerMove,{passive:true})
  document.addEventListener('visibilitychange',onVisibility)
  media.addEventListener('change',onVisibility)
  toggle.querySelector<HTMLElement>('.fluxbot-avatar')!.dataset.motion='paused'
  paint(0);sync()
  return {
    update(nextThinking:boolean,nextVisible:boolean,error=''){
      const changed=thinking!==nextThinking||visible!==nextVisible
      if(thinking&&!nextThinking&&!error)celebrateUntil=performance.now()+1100
      thinking=nextThinking;visible=nextVisible
      if(changed){updateGaze();sync()}
    },
    dispose(){disposed=true;cancelAnimationFrame(frame);avatar.dataset.motion='paused';window.removeEventListener('pointermove',onPointerMove);document.removeEventListener('visibilitychange',onVisibility);media.removeEventListener('change',onVisibility)},
  }
}
