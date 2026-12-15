import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export let is_verbose = false;
if (process.argv.includes("--verbose")) {
    is_verbose = true;
}
const isJest = typeof process !== 'undefined' && !!process.env.JEST_WORKER_ID;
if (isJest) {
    // is_verbose = true; // comment out to disable verbose logging in JEST test runner
}

const logFilePrefix = "--logFile=";

export function getLogPaths(argv = process.argv, homeDir = os.homedir()) {
    // Keep the full path after the option prefix; a valid path may itself contain '='.
    const cliLogFile = argv.find((arg) => arg.startsWith(logFilePrefix))?.slice(logFilePrefix.length);
    if (cliLogFile) {
        return { targetLogFile: cliLogFile, targetDir: path.dirname(cliLogFile) };
    }

    const targetDir = path.join(homeDir, ".local", "share", "mcp-server-commands");
    return { targetLogFile: path.join(targetDir, "commands.log"), targetDir };
}

if (is_verbose) {
    always_log("INFO: verbose logging enabled");
}

export function verbose_log(message: string, data?: any) {
    if (is_verbose) {
        always_log(message, data);
    }
}

export function always_log(message: string, data?: any) {

    // LOGGING NOTES:
    // https://modelcontextprotocol.io/docs/tools/debugging#implementing-logging
    // * STDIO transport => STDERR captured by host app (i.e. Claude Desktop which writes to ~/Library/Logs/Claude/mcp.log)
    // * Streamable HTTP transport => suggests server side capture (i.e. log file)
    // * and/or log to MCP client regardless of transport
    //   server.sendLoggingMessage({
    //       level: "info",
    //       data: message,
    //   });
    //   // sends a message like:
    //   server.notification({
    //      method: "notifications/message",
    //      params: {
    //          level: "warning",
    //          logger: "mcp-server-commands",
    //          data: "ListToolsRequest2",
    //      },
    //   });

    if (isJest) {
        // * JEST => log to console so I can see in test runner output
        console.log(`${message}${data ? ": " + JSON.stringify(data) : ""}`);
        return;
    }

    // * all transports => server side log file
    const timestamp = new Date().toISOString();
    const logMessage = `[${timestamp}] ${message}${data ? ": " + JSON.stringify(data) : ""}`;
    const { targetLogFile, targetDir } = getLogPaths();
    try {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.appendFileSync(targetLogFile, logMessage + "\n");
    } catch (error) {
        // Logging must not prevent a command from running or a tool response from
        // reaching the MCP client. Keep the diagnostic on the transport's stderr.
        console.error("Unable to write mcp-server-commands log:", error);
    }
}
