// The bare-pack bundle wrapper (bundle/app.bundle.mjs) is imported as a plain
// string that is handed to the Bare worklet via react-native-bare-kit — its
// default export never executes inside React Native.
declare module '*.mjs' {
  const bundle: string
  export default bundle
}
