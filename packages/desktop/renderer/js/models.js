/** Models offered in the agent panel. The ids come from packages/protocol/src/models.ts, and a test compares them. */
const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];
const THREE = ['low', 'medium', 'high'];

export const MODELS = {
  'claude-code': [
    { id: 'fable', name: 'Fable', efforts: ALL },
    { id: 'opus', name: 'Opus', efforts: ALL },
    { id: 'sonnet', name: 'Sonnet', efforts: ALL },
    { id: 'haiku', name: 'Haiku', efforts: THREE },
  ],
  antigravity: [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', efforts: THREE },
    { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gemini-helium', name: 'Gemini Helium', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: THREE },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: THREE },
  ],
};

export const RUNTIMES = {
  'claude-code': { name: 'Claude Code', tool: 'claude', color: '#E8945A', install: 'https://code.claude.com/docs/en/setup' },
  antigravity: { name: 'Antigravity', tool: 'agy', color: '#5EA6FF', install: 'https://antigravity.google/download' },
};
