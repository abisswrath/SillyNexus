// The only hash-wasm function the app uses. Importing it from here keeps the lazy chunk tree-shaken.
export { argon2id } from 'hash-wasm';
