// Browser-safe leaf, as with deviceSerials in localProductCode. Importing
// the package entry would cross the storefront's runtime boundary.
export { productCode, type VisualCode } from '../../../packages/catalog/src/visualCode';
