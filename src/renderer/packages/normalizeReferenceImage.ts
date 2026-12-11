const supported = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i

export async function normalizeReferenceImage(dataUrl: string): Promise<string> {
  if (!dataUrl.startsWith('data:')) return dataUrl
  if (!dataUrl.slice(dataUrl.indexOf(',') + 1)) throw new Error('Reference image is empty')
  const image = new Image()
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(new Error('Cannot decode reference image'))
    image.src = dataUrl
  })
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('Invalid reference image dimensions')
  if (supported.test(dataUrl)) return dataUrl
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Cannot create reference image canvas')
  context.drawImage(image, 0, 0)
  const png = canvas.toDataURL('image/png')
  if (!/^data:image\/png;base64,.+/i.test(png)) throw new Error('Cannot encode reference image')
  return png
}
