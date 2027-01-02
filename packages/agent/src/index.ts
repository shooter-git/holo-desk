/**
 * @holo/agent: HO[LO]'s in-app agent. Its tools work on the open song through the job-scoped
 * endpoints only, and reach the harness through the MCP server in mcp.ts (its protocol, mcp-protocol.ts,
 * is `holo mcp`'s too).
 */
export * from './api.ts';
export * from './args.ts';
export {
  type ClientHello,
  claimStdout,
  createServer,
  type Message,
  PROTOCOL_VERSIONS,
  type ResourceInfo,
  type Resources,
  type ResourceTemplate,
  type Server,
  type ServerOptions,
  serveStdio,
  type ToolCall,
  VERSION,
} from './mcp-protocol.ts';
export { type ListedTool, listTools } from './tool-list.ts';
export { audioNotes, NOTE_TOOL_FIELDS, noteArgText } from './tools/audio-notes.ts';
export * from './tools/common.ts';
export { TOOLS, toolNamed } from './tools/index.ts';
export { notationLength, placeNotes } from './tools/notes.ts';
export { analysisText, analyzePlayed, playedText, recordedNotes } from './tools/play.ts';
export { measureMore, toolsFor } from './tools/playbook.ts';
export { instrumentRef } from './tools/tracks.ts';
