import { expect, test } from "bun:test";
import { infoPlist } from "../src/mac.ts";

test("an app says its name, its identifier and why it wants the microphone, in XML", () => {
  const plist = infoPlist("Mine & yours", "nl.example.copy", true);
  expect(plist).toContain("<key>CFBundleExecutable</key><string>Mine &amp; yours</string>");
  expect(plist).toContain("<key>CFBundleIdentifier</key><string>nl.example.copy</string>");
  expect(plist).toContain("<key>NSMicrophoneUsageDescription</key>");
  expect(plist).toContain("<key>CFBundleIconFile</key><string>icon.icns</string>");
  expect(infoPlist("Corvi", "nl.example", false)).not.toContain("CFBundleIconFile");
});
