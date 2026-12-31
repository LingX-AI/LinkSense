import { expect, it } from "vitest";
import { fromWindowsSandboxPath, toWindowsSandboxPath } from "../src/desktop-sandbox-path.js";

it("maps drive-relative Git Bash paths without losing Windows filenames", () => {
  expect(toWindowsSandboxPath("D:\\Workspaces\\Agent's Demo\\résumé.txt")).toBe("/d/Workspaces/Agent's Demo/résumé.txt");
  expect(fromWindowsSandboxPath("/d/Workspaces/Agent's Demo/résumé.txt")).toBe("D:\\Workspaces\\Agent's Demo\\résumé.txt");
  expect(fromWindowsSandboxPath("/d")).toBe("D:\\");
  expect(fromWindowsSandboxPath("document.txt")).toBe("document.txt");
  expect(fromWindowsSandboxPath("D:\\Workspaces\\file.txt")).toBe("D:\\Workspaces\\file.txt");
});
it("rejects unsupported Windows working directories", () => {
  expect(() => toWindowsSandboxPath("\\\\host\\share")).toThrow("HARNESS_WINDOWS_PATH_UNSUPPORTED");
  expect(() => toWindowsSandboxPath("C:relative")).toThrow("HARNESS_WINDOWS_PATH_UNSUPPORTED");
});
