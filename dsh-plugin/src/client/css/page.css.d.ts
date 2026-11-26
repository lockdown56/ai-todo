/**
 * Type for a stylesheet read through the build's `?inline` loader: the module's
 * default export is the sheet text.
 */
declare module '*.css?inline' {
  const text: string
  export default text
}
