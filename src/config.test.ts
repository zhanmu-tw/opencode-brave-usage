import { describe, expect, test } from "bun:test";
import { parsePluginOptions } from "./config.js";

const PLUGIN_DIR = "/home/jd/code/opencode-brave-usage";

describe("parsePluginOptions", () => {
  test("reads this plugin's options from the global config", () => {
    const text = JSON.stringify({
      plugins: [
        { package: PLUGIN_DIR, options: { adminKey: "bsk_admin_live_x", monthlyCap: 2000, freeAllowanceUsd: 5 } },
      ],
    });
    expect(parsePluginOptions(text, PLUGIN_DIR)).toEqual({
      adminKey: "bsk_admin_live_x", monthlyCap: 2000, freeAllowanceUsd: 5,
    });
  });

  test("ignores placeholder keys and tolerates full-line comments", () => {
    const text = `{
      // a comment
      "plugins": [{ "package": "${PLUGIN_DIR}", "options": { "adminKey": "bsk_admin_live_REPLACE_ME" } }]
    }`;
    expect(parsePluginOptions(text, PLUGIN_DIR)).toEqual({});
  });

  test("returns undefined for other plugins and malformed JSON", () => {
    expect(parsePluginOptions(JSON.stringify({ plugins: [{ package: "/elsewhere", options: {} }] }), PLUGIN_DIR)).toBeUndefined();
    expect(parsePluginOptions("{not json", PLUGIN_DIR)).toBeUndefined();
  });
});
