# Landing pages: measured results (2026-12-22)

All numbers come from a local demo: in-memory database, 8 demo products with generated images, one published page per
template, shop "Demo Fashion BD", served on `http://localhost:4400` with brotli. No real customers, keys or servers.

## Screenshots (390 px wide, iPhone-size, Chrome)

`<template>-390.png` is the full page and `<template>-390-fold.png` is the first screen. The templates are single-long (Bangla),
single-offer (English), bundle, catalog, flash-sale and preorder (Bangla).
Every page had layout shift 0, no horizontal overflow and no console errors, and fired only `ViewContent` on load.

## Lighthouse 12, mobile preset (simulated slow 4G, 4x CPU slowdown), 3 runs each

| Template | Performance | Accessibility | Best practices | SEO | FCP | LCP | TBT | CLS | Page weight |
|---|---|---|---|---|---|---|---|---|---|
| single-long run 1 / 2 / 3 | 99 / 90 / 92 | 100 | 100 | 100 | 0.9–1.0 s | 0.9–1.2 s | 40–400 ms | 0 | 33 KiB |
| catalog run 1 / 2 / 3 | 82 / 98 / 99 | 100 | 100 | 100 | 0.7–1.3 s | 0.9–1.8 s | 100–370 ms | 0 | 38 KiB |

The median runs are saved as `lighthouse-single-long-mobile.html` (92) and `lighthouse-catalog-mobile.html` (98).
The spread between runs comes from the test machine. It was running other builds at the same time, and TBT moves the most.
Before this round of fixes, single-long scored 79 (TBT 500 ms) and catalog 87, with SEO 58 and accessibility 96.
The fixes were:
- the script no longer rewrites server-rendered prices on load
- off-screen sections skip layout
- a meta description fallback
- AA-contrast template colours and compare price

Not measured: a real phone on a real 4G network, and the page served through the Astro storefront proxy and nginx.

## End to end (Chrome at 390 px, Bangla page single-long)

The test filled the form with a Bangla-digit phone ০১৭১২৩৪৫৬৭৮, size L and quantity 2, then submitted it:
- order #1001 was created, total ৳3,760 (2 × ৳1,850 + ৳60 delivery)
- `ViewContent`, `AddToCart`, `InitiateCheckout` and `Purchase` each fired once
- the `Purchase` event_id equals the stored landing order's event id
- the hashed phone was sent
- UTM, fbclid and `_fbc` were stored on the order
