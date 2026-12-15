import { callTool, type ToolProps } from '../../src/worker/mcp/tools';
import { testEnv } from '../helpers';

export const FOOTER = 'Calculated by Chalkbook. Entries added by AI stay marked until confirmed in the app.';

export interface ToolOut {
  isError: boolean;
  text: string;
  // The JSON part of a success, or { error, field?, message } for an error.
  data: any;
}

export async function tool(props: ToolProps, name: string, args: unknown = {}): Promise<ToolOut> {
  const res = await callTool({ env: testEnv, props, baseUrl: 'https://x' }, name, args);
  const text = res.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
  if (res.isError) return { isError: true, text, data: res.structuredContent };
  const json = text.endsWith(FOOTER) ? text.slice(0, -FOOTER.length) : text;
  return { isError: false, text, data: JSON.parse(json) };
}

export const propsOf = (s: { userId: string; companyId: string }): ToolProps => ({ userId: s.userId, companyId: s.companyId });
