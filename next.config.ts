import type { NextConfig } from 'next';

/**
 * An id for this build, inlined into the client bundle so the service worker
 * registration can name it.
 *
 * public/sw.js is byte-identical from one deploy to the next, which means a
 * browser that re-checks it decides nothing has changed and keeps the worker it
 * installed on the visitor's first ever visit. Putting the build id in the
 * script URL is what makes a deploy actually replace the worker, and what lets
 * the worker name its cache after the build whose documents are in it.
 *
 * On Vercel the deployment id changes on every deploy even when the commit does
 * not, so it is preferred to the commit sha. The timestamp is the local-build
 * fallback: a `next build` on a laptop still produces an id nothing else used.
 */
const buildId =
  process.env.NEXT_PUBLIC_BUILD_ID ||
  process.env.VERCEL_DEPLOYMENT_ID ||
  process.env.VERCEL_GIT_COMMIT_SHA ||
  String(Date.now());

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,

  env: {
    NEXT_PUBLIC_BUILD_ID: buildId,
  },

  // The GTFS snapshot is gitignored and read with fs at runtime, so it has to be
  // traced into the serverless bundle of EVERY route that touches it. Pages
  // read it directly (the station page, the map, the planner), not just the API
  // routes, so this matches all of them rather than a hand-picked list that
  // silently misses the next page someone adds.
  outputFileTracingIncludes: {
    '/**/*': ['./data/gtfs/**'],
  },
};

export default config;
