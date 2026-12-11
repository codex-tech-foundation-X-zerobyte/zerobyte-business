# Redesign notes

New files
- src/landing.css      light public site (landing, guide, support, status, promoters, legal), floating header, hero scene
- src/redesign.css     depth tokens, light/dark fade, page transitions, loaders, skeletons, phone fixes (loaded last)
- src/components/loading.tsx   Loader, PageSkeleton (table / sales / reports / settings / overview), AdminShellSkeleton, AdminPageSkeleton

Changed
- src/components/PublicChrome.tsx  floating glass header, mobile menu, in-app links
- src/features/public/Landing.tsx  globe and orbits removed; animated hero scene with pointer parallax
- src/lib/theme.ts                 beginThemeFade() so light/dark eases instead of snapping
- src/App.tsx                      page changes cross-fade (View Transitions); admin gets its own skeleton
- src/AdminConsole.tsx, src/features/workspace/Workspace.tsx  use the new skeletons
- src/styles.css, src/public.css   old dark hero/console/globe rules removed
- src/css-app.ts, src/css-admin.ts import the new sheets last

Checks run: tsc, eslint, 179 unit tests, production build (all passing).
