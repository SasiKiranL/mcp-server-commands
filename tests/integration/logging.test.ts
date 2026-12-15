import os from "node:os";
import path from "node:path";
import { getLogPaths } from "../../src/logging.js";

describe("log file path selection", () => {
    test("uses the home directory on Windows when HOME is not configured", () => {
        const homeDir = "C:\\Users\\Example";
        expect(getLogPaths([], homeDir)).toEqual({
            targetDir: path.join(homeDir, ".local", "share", "mcp-server-commands"),
            targetLogFile: path.join(homeDir, ".local", "share", "mcp-server-commands", "commands.log"),
        });
    });

    test("preserves equals signs in a custom log file path", () => {
        const logFile = path.join(os.tmpdir(), "mcp=commands", "server=verbose.log");
        expect(getLogPaths([`--logFile=${logFile}`])).toEqual({
            targetDir: path.dirname(logFile),
            targetLogFile: logFile,
        });
    });

    test("falls back to the default when the custom path is empty", () => {
        const homeDir = path.join(os.tmpdir(), "home");
        expect(getLogPaths(["--logFile="], homeDir).targetLogFile).toBe(
            path.join(homeDir, ".local", "share", "mcp-server-commands", "commands.log"),
        );
    });
});
