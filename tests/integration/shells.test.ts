import { runProcess } from "../../src/run_process.js";
import { IS_UBUNTU } from "./is_ubuntu.js";
import process from "node:process";

const posixShellTest = process.platform === "win32" ? test.skip : test;
const windowsTest = process.platform === "win32" ? test : test.skip;

describe("test explicit shell use via executable mode (argv)", () => {
    // in contrast to shell mode which uses the default system shell
    // GOAL: ensure I can run other tests w/o hiccups
    //   so, assert simple scenarios
    //
    // PRN try shell mode (command_line)? ... mostly going to duplicate the following

    posixShellTest("should execute a simple bash command over STDIN", async () => {
        const result = await runProcess({
            argv: ["bash"],
            stdin_text: 'echo "Hello World"',
        });

        expect(result.structuredContent).toMatchObject({ exit_code: 0, stdout: "Hello World\n" });
    });

    posixShellTest("should handle command errors properly in bash", async () => {
        const result = await runProcess({
            argv: ["bash"],
            stdin_text: "othernonexistentcommand",
        });

        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
            exit_code: 127,
            stderr: "bash: line 1: othernonexistentcommand: command not found\n",
        });

    });


    (IS_UBUNTU || process.platform === "win32" ? test.skip : test)(
        "should handle fish shell command",
        async () => {
            const result = await runProcess({
                argv: ["fish"],
                stdin_text: 'echo "Hello from Fish"',
            });
            // console.log(result);
            expect(result.structuredContent).toMatchObject({ exit_code: 0, stdout: "Hello from Fish\n" });
        }
    );

    posixShellTest("should handle command errors properly in fish", async () => {
        const result = await runProcess({
            argv: ["fish", "-c", "totallynonexistentcommand"],
        });

        expect(result.isError).toBeTruthy();
        expect(result.structuredContent).toMatchObject({
            exit_code: 127,
            stderr: expect.stringContaining(
                "fish: Unknown command: totallynonexistentcommand\nfish: \ntotallynonexistentcommand\n^~~~~~~~~~~~~~~~~~~~~~~~^"
            ),
        });
    });

    posixShellTest("should execute zsh command", async () => {
        const result = await runProcess({
            argv: ["zsh"],
            stdin_text: 'echo "Hello from Zsh"',
        });
        // console.log(result);
        expect(result.structuredContent).toMatchObject({ exit_code: 0, stdout: "Hello from Zsh\n" });
    });

    posixShellTest("should handle command errors properly in zsh", async () => {
        const result = await runProcess({
            argv: ["zsh"],
            stdin_text: "completelynonexistentcommand",
        });

        expect(result.isError).toBeTruthy();
        expect(result.structuredContent).toMatchObject({
            exit_code: 127,
            stderr: expect.stringContaining("zsh: command not found: completelynonexistentcommand"),
        });
    });

    posixShellTest("should handle multiline scripts in zsh", async () => {
        const stdin_text = `
      echo "Line 1 from Zsh"
      for i in 1 2 3; do
        echo "Number $i"
      done
    `;
        const result = await runProcess({
            argv: ["zsh"],
            stdin_text: stdin_text,
        });
        // console.log(result);
        expect(result.structuredContent).toMatchObject({
            exit_code: 0,
            stdout: expect.stringContaining(`Line 1 from Zsh
Number 1
Number 2
Number 3`),
        });
    });

    posixShellTest("should respect working directory option", async () => {
        // FYI best to pick a path that is common on both macOS and Linux
        //  unfortunately, on macOS /tmp is a symlink to /private/tmp so that can cause issues
        // TODO make sure cwd is not already / in the test?
        // PRN use multiple paths would be another way around checking cwd of test runner
        const result = await runProcess({
            argv: ["bash"],
            stdin_text: "pwd",
            cwd: "/",
        });
        // console.log(result);
        expect(result.structuredContent).toMatchObject({ exit_code: 0, stdout: "/\n" });
    });

    posixShellTest("should handle bash multiline scripts", async () => {
        const stdin_text = `
      echo "Line 1"
      echo "Line 2"
      echo "Line 3"
    `;
        const result = await runProcess({
            argv: ["bash"],
            stdin_text: stdin_text,
        });
        // validate all of output:
        // console.log(result);
        expect(result.structuredContent).toMatchObject({
            exit_code: 0,
            stdout: expect.stringContaining(`Line 1
Line 2
Line 3`),
        });
    });

});

describe("PowerShell executable mode on Windows", () => {
    windowsTest("executes a script provided on stdin and captures output", async () => {
        const result = await runProcess({
            argv: ["powershell.exe", "-NoProfile", "-Command", "-"],
            stdin_text: "Write-Output 'Hello World'",
        });

        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toMatchObject({ exit_code: 0, stdout: expect.stringContaining("Hello World") });
    });

    windowsTest("reports PowerShell's non-zero exit code", async () => {
        const result = await runProcess({
            argv: ["powershell.exe", "-NoProfile", "-Command", "exit 7"],
        });

        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({ exit_code: 7 });
    });
});
