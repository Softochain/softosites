// PDFs the API answers as base64 in JSON (invoices, packing slips): saved or opened in a tab from the browser

export type Base64Document = { filename: string; contentType: string; base64: string }

function toBlobUrl(doc: Base64Document) {
  const binary = atob(doc.base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return URL.createObjectURL(new Blob([bytes], { type: doc.contentType }))
}

/** Saves the file under its own name */
export function downloadDocument(doc: Base64Document) {
  const url = toBlobUrl(doc)
  const link = document.createElement('a')
  link.href = url
  link.download = doc.filename
  document.body.append(link)
  link.click()
  link.remove()
  // The download has started by now; give slow browsers a moment before the URL goes away
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/**
 * For "Print": open the tab in the click itself (a tab opened after the request returns is blocked as a popup), then
 * point it at the PDF once it arrives. `tab` null (blocked anyway): the file is downloaded instead.
 */
export function openPrintTab() {
  return window.open('about:blank', '_blank')
}

export function showDocumentIn(tab: Window | null, doc: Base64Document) {
  if (!tab || tab.closed) return downloadDocument(doc)
  const url = toBlobUrl(doc)
  tab.location.href = url
  setTimeout(() => URL.revokeObjectURL(url), 120_000)
}
