// Google Analytics 4 credentials for usage analytics. See ANALYTICS.md.
//
// Keep these empty in the repository, so unpacked development builds never
// send events. `npm run package` writes the real values into the release zip
// from the GA_MEASUREMENT_ID and GA_API_SECRET environment variables.
globalThis.ENVVARS_ANALYTICS_CONFIG = {
  measurementId: '',
  apiSecret: '',
  debug: false,
};
