import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
    GetPromptRequestSchema,
    ListPromptsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { verbose_log } from "./logging.js";

const commandToolGuide =
    "Choose exactly one command tool. Use run_shell_command with a single command_line when you need shell syntax such as pipes, redirects, variables, or chaining. Use run_executable with argv when you want to launch a program directly or choose a shell explicitly; argv[0] is the executable and each later item is one literal argument. Do not combine these modes. Both run commands with this MCP server's operating-system user permissions; inspect potentially destructive commands before running them.";

export function registerPrompts(server: Server) {
    server.setRequestHandler(ListPromptsRequestSchema, async () => {
        verbose_log("INFO: ListPrompts");
        return {
            prompts: [{
                name: "command_tool_guide",
                description: "A short guide for choosing between shell and direct executable tools.",
            }],
        };
    });

    server.setRequestHandler(GetPromptRequestSchema, async (request) => {
        verbose_log("INFO: PromptRequest", request);
        if (request.params.name !== "command_tool_guide") {
            throw new Error(`Unknown prompt: ${request.params.name}`);
        }
        return {
            description: "Choose the right command execution tool.",
            messages: [{
                role: "user",
                content: {
                    type: "text",
                    text: commandToolGuide,
                },
            }],
        };
    });
}
