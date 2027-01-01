export function downloadBlob(filename: string, blob: Blob) {
  const link = document.createElement('a')
  link.download = filename
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.click()
  } finally {
    // Let the browser start reading the URL before releasing it.
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}
