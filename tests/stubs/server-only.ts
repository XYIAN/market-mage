// Stands in for the `server-only` package under Vitest. The real package
// throws unless a bundler resolves it with the react-server condition, which
// is what makes a client-side import of a server module fail the Next build.
export {}
