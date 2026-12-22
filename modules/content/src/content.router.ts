import { db } from '@shopnex/db'
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { createProcedures } from '@shopnex/rpc'
import {
  blogCategoryInput,
  blogCategoryOutput,
  blogPostInput,
  blogPostOutput,
  menuInput,
  menuOutput,
  pageInput,
  pageOutput,
} from './content.contract'
import * as blogService from './blog'
import * as menuService from './menus'
import * as pageService from './pages'

const { admin } = createProcedures()

const id = z.object({ id: z.uuid() })
const ids = z.object({ ids: z.array(z.uuid()).min(1).max(100) })
const found = <T>(row: T | null) => {
  if (!row) throw new ORPCError('NOT_FOUND')
  return row
}

// Online store → Navigation. Staff only for now (like themes); read/write_online_store scopes for apps later.
export const menus = {
  list: admin
    .route({ method: 'GET', path: '/admin/menus' })
    .output(z.array(menuOutput))
    .handler(({ context }) => menuService.list(context.shop.id, db)),
  get: admin
    .route({ method: 'GET', path: '/admin/menus/{id}' })
    .output(menuOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await menuService.getById(context.shop.id, input.id, db))),
  create: admin
    .route({ method: 'POST', path: '/admin/menus' })
    .output(menuOutput)
    .input(menuInput)
    .handler(({ input, context }) => menuService.create(context.shop.id, input, db)),
  update: admin
    .route({ method: 'PATCH', path: '/admin/menus/{id}' })
    .output(menuOutput)
    .input(id.extend(menuInput.partial().shape))
    .handler(async ({ input: { id, ...patch }, context }) =>
      found(await menuService.update(context.shop.id, id, patch, db)),
    ),
  deleteMany: admin
    .route({ method: 'DELETE', path: '/admin/menus/bulk' })
    .output(z.number().int())
    .input(ids)
    .handler(({ input, context }) => menuService.removeMany(context.shop.id, input.ids, db)),
  delete: admin
    .route({ method: 'DELETE', path: '/admin/menus/{id}' })
    .output(menuOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await menuService.remove(context.shop.id, input.id, db))),
}

// Online store → Pages. Staff only for now (like themes and menus); read/write_online_store scopes later.
export const pages = {
  list: admin
    .route({ method: 'GET', path: '/admin/pages' })
    .output(z.array(pageOutput))
    .handler(({ context }) => pageService.list(context.shop.id, db)),
  get: admin
    .route({ method: 'GET', path: '/admin/pages/{id}' })
    .output(pageOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await pageService.getById(context.shop.id, input.id, db))),
  create: admin
    .route({ method: 'POST', path: '/admin/pages' })
    .output(pageOutput)
    .input(pageInput)
    .handler(({ input, context }) => pageService.create(context.shop.id, input, db)),
  update: admin
    .route({ method: 'PATCH', path: '/admin/pages/{id}' })
    .output(pageOutput)
    .input(id.extend(pageInput.partial().shape))
    .handler(async ({ input: { id, ...patch }, context }) =>
      found(await pageService.update(context.shop.id, id, patch, db)),
    ),
  deleteMany: admin
    .route({ method: 'DELETE', path: '/admin/pages/bulk' })
    .output(z.number().int())
    .input(ids)
    .handler(({ input, context }) => pageService.removeMany(context.shop.id, input.ids, db)),
  delete: admin
    .route({ method: 'DELETE', path: '/admin/pages/{id}' })
    .output(pageOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await pageService.remove(context.shop.id, input.id, db))),
}

// Online store → Blog: posts. Staff only, like pages.
export const blogPosts = {
  list: admin
    .route({ method: 'GET', path: '/admin/blog/posts' })
    .output(z.array(blogPostOutput))
    .handler(({ context }) => blogService.list(context.shop.id, db)),
  get: admin
    .route({ method: 'GET', path: '/admin/blog/posts/{id}' })
    .output(blogPostOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await blogService.getById(context.shop.id, input.id, db))),
  create: admin
    .route({ method: 'POST', path: '/admin/blog/posts' })
    .output(blogPostOutput)
    .input(blogPostInput)
    .handler(({ input, context }) => blogService.create(context.shop.id, input, db)),
  update: admin
    .route({ method: 'PATCH', path: '/admin/blog/posts/{id}' })
    .output(blogPostOutput)
    .input(id.extend(blogPostInput.partial().shape))
    .handler(async ({ input: { id, ...patch }, context }) =>
      found(await blogService.update(context.shop.id, id, patch, db)),
    ),
  deleteMany: admin
    .route({ method: 'DELETE', path: '/admin/blog/posts/bulk' })
    .output(z.number().int())
    .input(ids)
    .handler(({ input, context }) => blogService.removeMany(context.shop.id, input.ids, db)),
  delete: admin
    .route({ method: 'DELETE', path: '/admin/blog/posts/{id}' })
    .output(blogPostOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await blogService.remove(context.shop.id, input.id, db))),
}

// Online store → Blog: categories. Deleting one keeps its posts, without a category.
export const blogCategories = {
  list: admin
    .route({ method: 'GET', path: '/admin/blog/categories' })
    .output(z.array(blogCategoryOutput))
    .handler(({ context }) => blogService.listCategories(context.shop.id, db)),
  get: admin
    .route({ method: 'GET', path: '/admin/blog/categories/{id}' })
    .output(blogCategoryOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await blogService.getCategory(context.shop.id, input.id, db))),
  create: admin
    .route({ method: 'POST', path: '/admin/blog/categories' })
    .output(blogCategoryOutput)
    .input(blogCategoryInput)
    .handler(({ input, context }) => blogService.createCategory(context.shop.id, input, db)),
  update: admin
    .route({ method: 'PATCH', path: '/admin/blog/categories/{id}' })
    .output(blogCategoryOutput)
    .input(id.extend(blogCategoryInput.partial().shape))
    .handler(async ({ input: { id, ...patch }, context }) =>
      found(await blogService.updateCategory(context.shop.id, id, patch, db)),
    ),
  deleteMany: admin
    .route({ method: 'DELETE', path: '/admin/blog/categories/bulk' })
    .output(z.number().int())
    .input(ids)
    .handler(({ input, context }) => blogService.removeCategories(context.shop.id, input.ids, db)),
  delete: admin
    .route({ method: 'DELETE', path: '/admin/blog/categories/{id}' })
    .output(blogCategoryOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await blogService.removeCategory(context.shop.id, input.id, db))),
}
