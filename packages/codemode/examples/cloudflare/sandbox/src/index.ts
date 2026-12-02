export { CodemodeSandboxDurableObject as Sandbox } from "@ark/codemode/cloudflare";

export default {
	fetch: () => new Response("Not found", { status: 404 }),
};
