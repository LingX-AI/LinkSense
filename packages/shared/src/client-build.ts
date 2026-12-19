import { z } from "zod";

export const CLIENT_BUILD_HEADER = "x-linksense-client-build";
export const SERVER_BUILD_HEADER = "x-linksense-build";
export const DESKTOP_PROTOCOL_HEADER = "x-linksense-desktop-protocol";
export const desktopProtocolVersion = 1;
// A server with only the Web build guard must reject native calls.
export const DESKTOP_LEGACY_BUILD_SENTINEL = "0".repeat(64);
export const desktopProtocolVersionSchema = z.string().regex(/^[1-9]\d{0,3}$/u).transform(Number);
export const buildIdSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export const buildInfoSchema = z.strictObject({ build_id: buildIdSchema });
export type BuildInfo = z.infer<typeof buildInfoSchema>;
