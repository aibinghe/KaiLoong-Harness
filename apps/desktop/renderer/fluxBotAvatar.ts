import './fluxBotAvatar.css'

const RADIUS = 36.8
const INK = 'fluxbot-ink'

/** FluxBot: a clean monochrome orb with tall capsule eyes. */
export function fluxBotAvatar(id: string): string {
  return `<span class="fluxbot-avatar" data-fluxbot-avatar="${id}" aria-hidden="true"><svg viewBox="0 0 80 80" focusable="false"><defs><clipPath id="${id}-clip"><circle cx="40" cy="40" r="${RADIUS}"/></clipPath></defs><g class="${INK}"><circle data-bot-head cx="40" cy="40" r="${RADIUS}"/></g><g class="fluxbot-cutout" clip-path="url(#${id}-clip)"><path data-bot-eye="0" d="${eyePath(0,0,0,0,1,0)}"/><path data-bot-eye="1" d="${eyePath(1,0,0,0,1,0)}"/></g></svg></span>`
}

type Point = [number, number]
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
