export interface ModelSpec {
  id: string;
  label: string;
  labelAr: string;
  efforts: string[];
  defaultEffort: string;
}

export const ANTIGRAVITY_MODELS: ModelSpec[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    labelAr: 'جيمناي 4 نيون (متوازن وقوي)',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    labelAr: 'جيمناي 4 كاربون (أعمق تفكير)',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    labelAr: 'جيمناي 4 هيدروجين (سريع واقتصادي)',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    labelAr: 'جيمناي هيليوم (سريع ومتوازن)',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
  },
  {
    id: 'gemini-pro-orchestrator-neon',
    label: 'Orchestrator (Neon)',
    labelAr: 'المنسّق الذكي — نيون',
    efforts: ['high'],
    defaultEffort: 'high',
  },
  {
    id: 'gemini-pro-orchestrator',
    label: 'Orchestrator (Carbon)',
    labelAr: 'المنسّق الذكي — كاربون',
    efforts: ['high'],
    defaultEffort: 'high',
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5 (through Antigravity)',
    labelAr: 'كلود أوبس 5.5 (عبر Antigravity)',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5 (through Antigravity)',
    labelAr: 'كلود سونيت 5.5 (عبر Antigravity)',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
];

export const CLAUDE_MODELS: ModelSpec[] = [
  {
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    labelAr: 'كلود فابل 5.2 (أقوى تفكير ومهام طويلة)',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    labelAr: 'كلود أوبس 5.6 (برمجة ومهام معقدة)',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'claude-sonnet-5-6',
    label: 'Claude Sonnet 5.6',
    labelAr: 'كلود سونيت 5.6 (متوازن وسريع)',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    labelAr: 'كلود هايكو 5.5 (سريع واقتصادي)',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'low',
  },
  {
    id: 'fable',
    label: 'Claude Fable (alias)',
    labelAr: 'فابل (أحدث إصدار)',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'opus',
    label: 'Claude Opus (alias)',
    labelAr: 'أوبس (أحدث إصدار)',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'sonnet',
    label: 'Claude Sonnet (alias)',
    labelAr: 'سونيت (أحدث إصدار)',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
  },
  {
    id: 'haiku',
    label: 'Claude Haiku (alias)',
    labelAr: 'هايكو (أحدث إصدار)',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'low',
  },
];

export const SMART_PRESETS = {
  eco: {
    id: 'eco',
    labelAr: 'توفير سريع',
    labelEn: 'Eco Fast',
    antigravity: { model: 'gemini-4-hydrogen', effort: 'low' },
    claude: { model: 'claude-haiku-5-5', effort: 'low' },
  },
  balanced: {
    id: 'balanced',
    labelAr: 'متوازن',
    labelEn: 'Balanced',
    antigravity: { model: 'gemini-4-neon', effort: 'medium' },
    claude: { model: 'claude-sonnet-5-6', effort: 'medium' },
  },
  max: {
    id: 'max',
    labelAr: 'أقصى دقة',
    labelEn: 'Max Precision',
    antigravity: { model: 'gemini-4-carbon', effort: 'high' },
    claude: { model: 'claude-fable-5-2', effort: 'max' },
  },
} as const;

export const SQUAD_COLORS: string[] = [
  '#5EA6FF',
  '#E8945A',
  '#3ECF8E',
  '#B48EAD',
  '#F2B84B',
  '#56B6C2',
  '#F472B6',
  '#A3BE8C',
];

export interface MissionTemplate {
  id: string;
  labelAr: string;
  labelEn: string;
  promptAr: string;
  promptEn: string;
}

export const MISSION_TEMPLATES: MissionTemplate[] = [
  {
    id: 'fullstack',
    labelAr: 'ميزة Full-Stack',
    labelEn: 'Full-Stack Feature',
    promptAr:
      'نريد بناء ميزة كاملة تشمل قاعدة البيانات والـ API وواجهة المستخدم والاختبارات. اقترحوا خطة متكاملة توضح كل قسم، الملفات المتوقعة، ومن يستلم كل جزء بدون تضارب.',
    promptEn:
      'Build a complete feature covering database, API, UI, and tests. Propose a unified plan specifying each slice, expected files, dependencies, and owners with zero overlap.',
  },
  {
    id: 'complex_bug',
    labelAr: 'إصلاح Bug معقد',
    labelEn: 'Complex Bug Fix',
    promptAr:
      'لدينا عطل نريد تشخيص سببه الجذري أولاً ثم توزيع الإصلاح واختبار عدم الرجوع (Regression) على أعضاء الفريق.',
    promptEn:
      'Diagnose the root cause first, then split the minimal fix and regression tests across squad members.',
  },
  {
    id: 'security_audit',
    labelAr: 'مراجعة أمنية',
    labelEn: 'Security Audit',
    promptAr:
      'افحصوا المشروع أمنياً (الصلاحيات، التحقق من المدخلات، تسريب الأسرار، حقن الأوامر) وقسّموا المراجعة والإصلاحات بينكم.',
    promptEn:
      'Audit auth, input validation, secret exposure, and injection risks, splitting review and remediation slices.',
  },
  {
    id: 'performance',
    labelAr: 'تحسين الأداء',
    labelEn: 'Performance Tuning',
    promptAr:
      'حددوا نقاط البطء في التطبيق واقترحوا تحسينات قابلة للقياس مع تقسيم الملفات بين الفريق وقياس قبل/بعد.',
    promptEn:
      'Identify bottlenecks and propose measurable optimizations split cleanly across the squad with before/after benchmarks.',
  },
];

export function modelsForRuntime(runtime: string): ModelSpec[] {
  return runtime === 'antigravity' ? ANTIGRAVITY_MODELS : CLAUDE_MODELS;
}

export function slugifyAgentName(name: string, runtime = 'claude'): string {
  const prefix = runtime === 'antigravity' ? 'agy' : runtime === 'claude-code' ? 'claude' : 'agent';
  const cleaned = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const suffix = cleaned || Math.random().toString(36).slice(2, 6);
  return `${prefix}-${suffix}`;
}
