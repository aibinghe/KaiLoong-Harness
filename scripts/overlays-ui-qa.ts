import '../apps/desktop/renderer/styles.css'
import { openWorkspaceDialog } from '../apps/desktop/renderer/workspaceDialog'
import { createImageLightbox, type ImageLightboxItem } from '../apps/desktop/renderer/imageLightbox'
import type { ProjectSnapshot } from '@fluxagent/workbench'

const host = document.querySelector<HTMLElement>('#app')!
host.innerHTML = '<button type="button" id="open-workspace">添加工作区</button><button type="button" id="open-image">预览图片</button>'
document.documentElement.dataset.cornerStyle = 'rounded'
let result: ProjectSnapshot['projects'][number] | null | undefined
let choose: ((value: { path: string; name: string } | null) => void) | undefined
let save: { resolve(value: ProjectSnapshot): void; reject(error: Error): void } | undefined
let addCalls = 0
let failImage = true
const image: ImageLightboxItem = { id: 'sample', title: '项目界面预览', source: { kind: 'attachment', path: '/fixture/preview.svg' } }
const lightbox = createImageLightbox({
  loadPreview: async () => failImage ? { mode: 'text' } : {
    mode: 'image', dataUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#ebeef5"/><rect x="32" y="32" width="576" height="336" rx="18" fill="white"/><text x="64" y="92" font-size="28" fill="#29314b">FluxAgent</text></svg>'),
  },
  exportImage: async () => null,
  notify: () => undefined,
})
const openWorkspace = () => {
  result = undefined
  void openWorkspaceDialog({
    chooseProjectFolder: () => new Promise(resolve => { choose = resolve }),
    addProject: () => { addCalls++; return new Promise((resolve, reject) => { save = { resolve, reject } }) },
  }, () => []).then(value => { result = value })
}
host.querySelector('#open-workspace')!.addEventListener('click', openWorkspace)
host.querySelector('#open-image')!.addEventListener('click', () => lightbox.open([image]))
Object.assign(window, { overlayQa: {
  result: () => result,
  addCalls: () => addCalls,
  chooseFolder: () => choose?.({ path: '/fixture/project-with-a-long-folder-name', name: '演示工作区' }),
  failSave: () => save?.reject(new Error('无法写入工作区，请重试。')),
  saveWorkspace: () => save?.resolve({ projects: [{ id: 'test-project', name: '演示工作区', path: '/fixture/project-with-a-long-folder-name' }] } as ProjectSnapshot),
  retryImage: () => { failImage = false },
  reopenImage: () => { lightbox.close(); lightbox.open([image]) },
  closeImage: lightbox.close,
  disposeImage: lightbox.dispose,
} })
