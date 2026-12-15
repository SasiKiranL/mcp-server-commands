import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { registerTools } from "../../src/tools.js";
import { registerPrompts } from "../../src/prompts.js";

describe("command tool definitions", () => {
    const handlers: Array<(request: any) => Promise<any>> = [];
    const server = {
        setRequestHandler: (_schema: unknown, handler: (request: any) => Promise<any>) => handlers.push(handler),
    } as unknown as Server;

    beforeAll(() => registerTools(server));

    test("advertises separate, required shell and executable inputs", async () => {
        const result = await handlers[0]({});

        expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual([
            "run_shell_command",
            "run_executable",
        ]);
        expect(result.tools[0].inputSchema.required).toEqual(["command_line"]);
        expect(result.tools[1].inputSchema.required).toEqual(["argv"]);
        expect(result.tools[0].inputSchema.additionalProperties).toBe(false);
        expect(result.tools[1].inputSchema.additionalProperties).toBe(false);
        expect(result.tools[0].outputSchema.required).toContain("stdout_truncated");
        expect(result.tools[0].description).toMatch(/shell syntax/i);
        expect(result.tools[1].description).toMatch(/directly.*without a shell/i);
        expect(result.tools[1].description).toMatch(/literal argument/i);
        expect(result.tools[0].inputSchema.properties.cwd.description).toMatch(/server process's current directory/i);
    });

    test("rejects arguments from the other execution mode", async () => {
        const result = await handlers[1]({
            params: {
                name: "run_shell_command",
                arguments: { argv: ["whoami"] },
            },
        });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("Use run_executable with 'argv'");
    });
});

describe("command tool guide prompt", () => {
    test("lists and returns the shell-versus-executable guidance", async () => {
        const handlers: Array<(request: any) => Promise<any>> = [];
        const server = {
            setRequestHandler: (_schema: unknown, handler: (request: any) => Promise<any>) => handlers.push(handler),
        } as unknown as Server;
        registerPrompts(server);

        const listed = await handlers[0]({});
        expect(listed.prompts.map((prompt: { name: string }) => prompt.name)).toEqual(["command_tool_guide"]);

        const prompt = await handlers[1]({ params: { name: "command_tool_guide", arguments: {} } });
        expect(prompt.messages[0].content.text).toContain("run_shell_command");
        expect(prompt.messages[0].content.text).toContain("run_executable");
    });
});
