import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { orpc } from '@/lib/orpc'

/** Runs an order change, then reloads the order (and the list) and says how it went. Resolves true on success */
export function useOrderAction() {
  const queryClient = useQueryClient()
  return async (action: Promise<unknown>, success: string) => {
    try {
      await action
      await queryClient.invalidateQueries({ queryKey: orpc.admin.orders.key() })
      toast.success(success)
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update order')
      return false
    }
  }
}
