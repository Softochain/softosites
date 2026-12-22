// A blog post's state, from its publish date alone: none = draft, later than now = scheduled, otherwise published
export type PostStatus = 'draft' | 'scheduled' | 'published'

export function postStatus(publishedAt: Date | string | null, now: Date = new Date()): PostStatus {
  if (!publishedAt) return 'draft'
  return new Date(publishedAt).getTime() > now.getTime() ? 'scheduled' : 'published'
}

export const POST_STATUS_LABELS: Record<PostStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  published: 'Published',
}
