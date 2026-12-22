// Add (id null) or edit a blog category: title, description and its search engine listing. Deleting it keeps its
// posts, without a category.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { slug } from '@shopnex/catalog/contract'
import { blogCategoryInput } from '@shopnex/content/contract'
import { FormError, TextField, TextareaField, setServerError, useZodForm } from '@/components/admin/form'
import { PageHeader } from '@/components/admin/page-header'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FieldGroup } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { client, orpc, type Outputs } from '@/lib/orpc'
import { LoadError } from '@/components/not-found'

type Category = Outputs['admin']['blogCategories']['get']

const back = { to: '/admin/online-store/blog/categories', label: 'Blog categories' } as const

// Blank handle on a new category = generated from the title
const categoryForm = blogCategoryInput.extend({
  handle: slug.or(z.literal('')),
  description: z.string().max(5000),
})
type CategoryFormInput = z.input<typeof categoryForm>

const toValues = (c: Category | null): CategoryFormInput => ({
  title: c?.title ?? '',
  handle: c?.handle ?? '',
  description: c?.description ?? '',
  seo: { title: c?.seoTitle ?? null, description: c?.seoDescription ?? null },
})

export function CategoryEditor({ id }: { id: string | null }) {
  const { data, error } = useQuery({
    ...orpc.admin.blogCategories.get.queryOptions({ input: { id: id ?? '' } }),
    enabled: id !== null,
  })
  if (error) return <LoadError error={error} noun="Blog category" back={back} />
  if (id && !data) return <Skeleton className="h-96 w-full" />
  return <CategoryForm category={data ?? null} />
}

function CategoryForm({ category }: { category: Category | null }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const form = useZodForm(categoryForm, { defaultValues: toValues(category) })
  const [confirmDelete, setConfirmDelete] = useState(false)

  // After saving, the saved category is the new baseline (no unsaved changes)
  useEffect(() => form.reset(toValues(category)), [category, form])

  // Post lists show category titles, so they refresh too
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.admin.blogCategories.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.admin.blogPosts.key() }),
    ])

  const onSubmit = form.handleSubmit(async ({ handle, ...values }) => {
    try {
      if (category) {
        const saved = await client.admin.blogCategories.update({
          id: category.id,
          ...values,
          handle: handle || category.handle,
        })
        queryClient.setQueryData(orpc.admin.blogCategories.get.queryKey({ input: { id: category.id } }), saved)
        await refresh()
        toast.success('Category saved')
      } else {
        const created = await client.admin.blogCategories.create({ ...values, handle: handle || undefined })
        await refresh()
        toast.success('Category created')
        navigate({ to: '/admin/online-store/blog/categories/$id', params: { id: created.id }, replace: true })
      }
    } catch (error) {
      setServerError(form, error, { CONFLICT: 'handle' })
    }
  })

  const remove = useMutation({
    mutationFn: () => client.admin.blogCategories.delete({ id: category!.id }),
    onSuccess: async () => {
      await refresh()
      toast.success('Category deleted')
      navigate({ to: back.to })
    },
    onError: (e) => toast.error(e.message),
  })

  const title = form.watch('title')
  const description = form.watch('description')

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <PageHeader
        back={back}
        title={category ? category.title : 'Add blog category'}
        actions={
          <>
            {category && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            )}
          </>
        }
      />
      <UnsavedBar
        dirty={form.formState.isDirty || category === null}
        saving={form.formState.isSubmitting}
        onDiscard={() => form.reset()}
      />
      <FormError form={form} />

      <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
        <Card>
          <CardContent>
            <FieldGroup>
              <TextField control={form.control} name="title" label="Title" placeholder="News" />
              <TextareaField
                control={form.control}
                name="description"
                label="Description"
                rows={4}
                description="Shown at the top of the category's page on the storefront."
              />
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Search engine listing</CardTitle>
            <CardDescription>The category&apos;s URL and how it appears in search results.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <TextField
                control={form.control}
                name="handle"
                label="URL handle"
                autoComplete="off"
                placeholder={category ? undefined : 'From the title'}
                description="/blog/category/…"
              />
              <TextField
                control={form.control}
                name="seo.title"
                label="Page title"
                nullable
                target={60}
                placeholder={title}
              />
              <TextareaField
                control={form.control}
                name="seo.description"
                label="Meta description"
                nullable
                target={160}
                rows={3}
                placeholder={description}
              />
            </FieldGroup>
          </CardContent>
        </Card>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {category?.title}?</DialogTitle>
            <DialogDescription>Its posts stay, without a category.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete category
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  )
}
