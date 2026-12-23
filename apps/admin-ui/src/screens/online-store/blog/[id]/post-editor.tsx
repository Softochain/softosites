// Add (id null) or edit a blog post: title, content, excerpt, image, author, category, tags, visibility (draft,
// published or scheduled for a date) and its search engine listing.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useId, useState } from 'react'
import { useController } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { slug } from '@shopnex/catalog/contract'
import { blogPostInput } from '@shopnex/content/contract'
import {
  DateTimeField,
  FormError,
  SelectField,
  TagsField,
  TextField,
  TextareaField,
  setServerError,
  useZodForm,
} from '@/components/admin/form'
import { PageHeader } from '@/components/admin/page-header'
import { RichTextEditor } from '@/components/admin/rich-text-editor'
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
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDateTime } from '@/lib/format'
import { client, orpc, type Outputs } from '@/lib/orpc'
import { ImageSetting } from '@/screens/online-store/themes/[id]/image-setting'
import { LoadError } from '@/components/not-found'
import { postStatus } from '../post-status'

type Post = Outputs['admin']['blogPosts']['get']

const back = { to: '/admin/online-store/blog', label: 'Blog' } as const

// The category select's value for "no category" (a select item can't hold null)
const NO_CATEGORY = 'none'

const VISIBILITY_OPTIONS = [
  { value: 'draft', label: 'Draft' },
  { value: 'published', label: 'Published' },
  { value: 'scheduled', label: 'Scheduled' },
] as const

// Blank handle on a new post = generated from the title. Visibility is chosen here and becomes `publishedAt` on save.
const postForm = blogPostInput
  .omit({ published: true, publishedAt: true, categoryId: true })
  .extend({
    handle: slug.or(z.literal('')),
    bodyHtml: z.string().max(500_000),
    excerpt: z.string().max(1000),
    categoryId: z.string(),
    tags: z.array(z.string().max(100)).max(100),
    visibility: z.enum(['draft', 'published', 'scheduled']),
    scheduledAt: z.date().nullable(),
  })
  .superRefine((values, ctx) => {
    if (values.visibility === 'scheduled' && !(values.scheduledAt && values.scheduledAt > new Date())) {
      ctx.addIssue({ code: 'custom', path: ['scheduledAt'], message: 'Choose a date and time in the future' })
    }
  })
type PostFormInput = z.input<typeof postForm>
type PostFormOutput = z.output<typeof postForm>

const toValues = (p: Post | null): PostFormInput => {
  const status = p ? postStatus(p.publishedAt) : 'published'
  return {
    title: p?.title ?? '',
    handle: p?.handle ?? '',
    bodyHtml: p?.bodyHtml ?? '',
    excerpt: p?.excerpt ?? '',
    imageUrl: p?.imageUrl ?? '',
    imageAlt: p?.imageAlt ?? null,
    authorName: p?.authorName ?? null,
    categoryId: p?.categoryId ?? NO_CATEGORY,
    tags: p?.tags ?? [],
    seo: { title: p?.seoTitle ?? null, description: p?.seoDescription ?? null },
    visibility: status,
    scheduledAt: status === 'scheduled' && p?.publishedAt ? new Date(p.publishedAt) : null,
  }
}

// The publish fields the API takes for the chosen visibility. Publishing keeps the date a live post already has; a
// draft or scheduled post goes live now.
function publishFields(values: PostFormOutput, post: Post | null) {
  if (values.visibility === 'draft') return { published: false, publishedAt: null }
  if (values.visibility === 'scheduled') return { published: true, publishedAt: values.scheduledAt }
  const current = post?.publishedAt ? new Date(post.publishedAt) : null
  return { published: true, publishedAt: current && current <= new Date() ? current : new Date() }
}

export function PostEditor({ id }: { id: string | null }) {
  const { data, error } = useQuery({
    ...orpc.admin.blogPosts.get.queryOptions({ input: { id: id ?? '' } }),
    enabled: id !== null,
  })
  if (error) return <LoadError error={error} noun="Blog post" back={back} />
  if (id && !data) return <Skeleton className="h-96 w-full" />
  return <PostForm post={data ?? null} />
}

function PostForm({ post }: { post: Post | null }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const form = useZodForm(postForm, { defaultValues: toValues(post) })
  const [confirmDelete, setConfirmDelete] = useState(false)
  const bodyId = useId()
  const imageId = useId()
  const body = useController({ control: form.control, name: 'bodyHtml' })
  const image = useController({ control: form.control, name: 'imageUrl' })
  const { data: categories } = useQuery(orpc.admin.blogCategories.list.queryOptions())

  // After saving, the saved post is the new baseline (no unsaved changes)
  useEffect(() => form.reset(toValues(post)), [post, form])

  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.blogPosts.key() })

  const onSubmit = form.handleSubmit(async (values) => {
    const { handle, categoryId, visibility: _visibility, scheduledAt: _scheduledAt, ...fields } = values
    const input = {
      ...fields,
      imageUrl: fields.imageUrl || null,
      categoryId: categoryId === NO_CATEGORY ? null : categoryId,
      ...publishFields(values, post),
    }
    try {
      if (post) {
        const saved = await client.admin.blogPosts.update({ id: post.id, ...input, handle: handle || post.handle })
        queryClient.setQueryData(orpc.admin.blogPosts.get.queryKey({ input: { id: post.id } }), saved)
        await refresh()
        toast.success('Post saved')
      } else {
        const created = await client.admin.blogPosts.create({ ...input, handle: handle || undefined })
        await refresh()
        toast.success('Post created')
        navigate({ to: '/admin/online-store/blog/$id', params: { id: created.id }, replace: true })
      }
    } catch (error) {
      setServerError(form, error, { CONFLICT: 'handle', BAD_REQUEST: 'categoryId' })
    }
  })

  const remove = useMutation({
    mutationFn: () => client.admin.blogPosts.delete({ id: post!.id }),
    onSuccess: async () => {
      await refresh()
      toast.success('Post deleted')
      navigate({ to: back.to })
    },
    onError: (e) => toast.error(e.message),
  })

  const title = form.watch('title')
  const excerpt = form.watch('excerpt')
  const visibility = form.watch('visibility')
  const categoryOptions = [
    { value: NO_CATEGORY, label: 'None' },
    ...(categories ?? []).map((c) => ({ value: c.id, label: c.title })),
  ]

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <PageHeader
        back={back}
        title={post ? post.title : 'Add blog post'}
        actions={
          <>
            {post && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            )}
          </>
        }
      />
      <UnsavedBar
        dirty={form.formState.isDirty || post === null}
        saving={form.formState.isSubmitting}
        onDiscard={() => form.reset()}
      />
      <FormError form={form} />

      <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
        <div className="space-y-4">
          <Card>
            <CardContent>
              <FieldGroup>
                <TextField control={form.control} name="title" label="Title" placeholder="Our summer collection" />
                <Field>
                  <FieldLabel htmlFor={bodyId}>Content</FieldLabel>
                  <RichTextEditor
                    id={bodyId}
                    value={body.field.value}
                    onChange={body.field.onChange}
                    invalid={!!body.fieldState.error}
                  />
                </Field>
                <TextareaField
                  control={form.control}
                  name="excerpt"
                  label="Excerpt"
                  rows={3}
                  description="A short summary for blog lists and search results."
                />
              </FieldGroup>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Search engine listing</CardTitle>
              <CardDescription>The post&apos;s URL and how it appears in search results.</CardDescription>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <TextField
                  control={form.control}
                  name="handle"
                  label="URL handle"
                  autoComplete="off"
                  placeholder={post ? undefined : 'From the title'}
                  description="/blog/…"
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
                  placeholder={excerpt}
                />
              </FieldGroup>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Visibility</CardTitle>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <SelectField
                  control={form.control}
                  name="visibility"
                  label="Status"
                  options={VISIBILITY_OPTIONS}
                  description={
                    visibility === 'published' && post?.publishedAt && postStatus(post.publishedAt) === 'published'
                      ? `Published ${formatDateTime(post.publishedAt)}`
                      : visibility === 'draft'
                        ? 'Drafts stay here, off the storefront.'
                        : undefined
                  }
                />
                {visibility === 'scheduled' && (
                  <DateTimeField
                    control={form.control}
                    name="scheduledAt"
                    label="Publish on"
                    description="The post appears on the storefront at this time."
                  />
                )}
              </FieldGroup>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Organization</CardTitle>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <TextField control={form.control} name="authorName" label="Author" nullable autoComplete="off" />
                <SelectField control={form.control} name="categoryId" label="Category" options={categoryOptions} />
                <TagsField
                  control={form.control}
                  name="tags"
                  label="Tags"
                  description="Separate with commas, e.g. news, summer"
                />
              </FieldGroup>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Image</CardTitle>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <Field data-invalid={image.fieldState.error ? true : undefined}>
                  <FieldLabel htmlFor={imageId}>Featured image</FieldLabel>
                  <ImageSetting
                    id={imageId}
                    value={image.field.value ?? ''}
                    onChange={(url) => image.field.onChange(url)}
                  />
                  <FieldError errors={[image.fieldState.error]} />
                </Field>
                <TextField
                  control={form.control}
                  name="imageAlt"
                  label="Alt text"
                  nullable
                  description="Describes the image for screen readers and search engines."
                />
              </FieldGroup>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {post?.title}?</DialogTitle>
            <DialogDescription>It disappears from the storefront, the blog feed and the sitemap.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete post
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  )
}
