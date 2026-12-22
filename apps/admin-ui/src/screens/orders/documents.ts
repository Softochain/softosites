import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { downloadDocument, openPrintTab, showDocumentIn } from '@/lib/pdf'
import { orpc } from '@/lib/orpc'

export type DocumentKind = 'invoice' | 'packing_slip'

/**
 * Invoice / packing slip PDFs from the server, one page per order. `download` saves the file; `print` opens it in a
 * new tab (the tab is opened in the click, so it is not blocked as a popup).
 */
export function useOrderDocuments() {
  const documents = useMutation(orpc.admin.orders.documents.mutationOptions())
  const get = async (kind: DocumentKind, ids: string[], how: 'download' | 'print') => {
    const tab = how === 'print' ? openPrintTab() : null
    try {
      const doc = await documents.mutateAsync({ kind, ids })
      if (how === 'print') showDocumentIn(tab, doc)
      else downloadDocument(doc)
    } catch (error) {
      tab?.close()
      toast.error(error instanceof Error ? error.message : 'Could not make the PDF')
    }
  }
  return { get, pending: documents.isPending, kind: documents.variables?.kind }
}
