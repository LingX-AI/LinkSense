/* eslint-disable @typescript-eslint/no-empty-object-type, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars -- Vitest merges matcher interfaces by declaration and its generic signature must match exactly. */

type TestingLibraryMatchers<E, R> =
  import("@testing-library/jest-dom/matchers").TestingLibraryMatchers<E, R>

declare module "vitest" {
  interface Assertion<
    R extends void | Promise<void> = void,
    T = unknown,
  > extends TestingLibraryMatchers<any, R> {}

  interface AsymmetricMatchersContaining
    extends TestingLibraryMatchers<any, any> {}
}

export {}
