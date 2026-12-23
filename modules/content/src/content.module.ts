import { defineModule } from '@shopnex/kit'
import {
  blogCategories as blogCategoryRoutes,
  blogPosts as blogPostRoutes,
  menus as menuRoutes,
  pages as pageRoutes,
} from './content.router'
import { blogCategories, blogPosts, menus, pages } from './content.schema'

export const contentModule = defineModule({
  name: 'content',
  dependsOn: ['catalog', 'core', 'db', 'languages', 'rpc'],
  tables: { menus, pages, blogCategories, blogPosts },
  router: { menus: menuRoutes, pages: pageRoutes, blogPosts: blogPostRoutes, blogCategories: blogCategoryRoutes },
})
