export {
	Connection,
	isConnectionLost,
	nodePlatform,
	RemoteError,
	type ConnectionOptions,
	type RemoteInfo,
	type Reply,
	type RequestOptions,
	type Transport,
	type TransportEvents,
} from "./connection/client.ts";
export { LocalExecutionEnv, type LocalExecutionEnvOptions } from "./files/list-files.ts";
export { RemoteExecutionEnv, type RemoteExecutionEnvOptions } from "./remote-environment.ts";
export { openTerminal, RemoteTerminal, type TerminalForeground, type TerminalOptions } from "./terminals/terminal.ts";
export { openProcess, RemoteProcess, type ProcessOptions } from "./processes/process.ts";
export { RemoteWatcher, type RemoteWatchOptions } from "./files/watch.ts";
export {
	acceptHostKey,
	connectSsh,
	deployDaemon,
	detectPlatform,
	forgetHostKey,
	HostKeyChangedError,
	HostKeyUnknownError,
	localDaemon,
	packagedDaemon,
	runDaemon,
	type RemotePlatform,
	type SshConnectOptions,
	SshError,
	type SshTarget,
	scanHostKey,
	sshArguments,
	sshConnection,
} from "./connection/ssh.ts";
