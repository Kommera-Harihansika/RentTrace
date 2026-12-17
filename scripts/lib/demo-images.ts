/**
 * Generates clearly-labelled SYNTHETIC demonstration photos (vector illustrations rendered to JPEG).
 * They are not real photographs and every image carries a "DEMONSTRATION IMAGE" banner.
 */
import sharp from 'sharp';

export type DemoView =
  | { kind: 'camera-side'; scratch: boolean }
  | { kind: 'camera-back'; scratch: boolean; crack: boolean }
  | { kind: 'drone'; gimbalTape?: boolean; scuff?: boolean }
  | { kind: 'lens'; dust?: boolean }
  | { kind: 'projector'; dent?: boolean };

const banner = (label: string) => `
  <rect x="0" y="0" width="800" height="54" fill="#5b21b6"/>
  <text x="20" y="35" font-family="Inter, DejaVu Sans, sans-serif" font-size="22" font-weight="700" fill="#fff">DEMONSTRATION IMAGE · synthetic</text>
  <text x="780" y="35" text-anchor="end" font-family="Inter, DejaVu Sans, sans-serif" font-size="20" fill="#ddd6fe">${label}</text>`;

function body(view: DemoView): string {
  switch (view.kind) {
    case 'camera-side':
      return `
        <rect x="170" y="170" width="460" height="270" rx="34" fill="#1f2937"/>
        <rect x="200" y="130" width="140" height="60" rx="12" fill="#111827"/>
        <circle cx="400" cy="305" r="110" fill="#0f172a" stroke="#475569" stroke-width="14"/>
        <circle cx="400" cy="305" r="60" fill="#1e3a8a" opacity="0.7"/>
        <text x="400" y="480" text-anchor="middle" font-family="Inter, DejaVu Sans" font-size="20" fill="#475569">left side of body</text>
        ${view.scratch ? '<path d="M215 230 L262 214" stroke="#e5e7eb" stroke-width="4" stroke-linecap="round"/><path d="M220 238 L258 226" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/><circle cx="238" cy="222" r="34" fill="none" stroke="#f59e0b" stroke-width="3" stroke-dasharray="6 5"/>' : ''}`;
    case 'camera-back':
      return `
        <rect x="150" y="150" width="500" height="300" rx="30" fill="#1f2937"/>
        <rect x="200" y="190" width="300" height="210" rx="10" fill="#0b1220" stroke="#334155" stroke-width="6"/>
        <circle cx="580" cy="250" r="26" fill="#334155"/><circle cx="580" cy="330" r="18" fill="#334155"/>
        <text x="400" y="490" text-anchor="middle" font-family="Inter, DejaVu Sans" font-size="20" fill="#475569">rear screen</text>
        ${view.scratch ? '<path d="M160 200 L190 190" stroke="#e5e7eb" stroke-width="3"/>' : ''}
        ${view.crack ? '<path d="M215 385 L250 350 L242 330 L285 300 L300 262 M250 350 L280 372 M285 300 L320 310" stroke="#f8fafc" stroke-width="3" fill="none" stroke-linejoin="round"/><circle cx="260" cy="335" r="70" fill="none" stroke="#ef4444" stroke-width="3" stroke-dasharray="8 6"/>' : ''}`;
    case 'drone':
      return `
        <rect x="330" y="250" width="140" height="100" rx="24" fill="#e5e7eb" stroke="#94a3b8" stroke-width="4"/>
        ${[[230, 180], [570, 180], [230, 420], [570, 420]].map(([x, y]) => `<line x1="400" y1="300" x2="${x}" y2="${y}" stroke="#94a3b8" stroke-width="12"/><ellipse cx="${x}" cy="${y}" rx="80" ry="14" fill="#cbd5e1" opacity="0.8"/>`).join('')}
        <circle cx="400" cy="372" r="22" fill="#1f2937"/>
        ${view.gimbalTape ? '<rect x="376" y="360" width="48" height="10" fill="#f59e0b"/>' : ''}
        ${view.scuff ? '<path d="M520 400 L600 404" stroke="#64748b" stroke-width="5"/>' : ''}`;
    case 'lens':
      return `
        <circle cx="400" cy="300" r="190" fill="#111827" stroke="#374151" stroke-width="20"/>
        <circle cx="400" cy="300" r="130" fill="#1e3a8a" opacity="0.75"/>
        <circle cx="360" cy="250" r="30" fill="#93c5fd" opacity="0.35"/>
        ${view.dust ? '<circle cx="455" cy="340" r="5" fill="#e5e7eb"/><circle cx="440" cy="355" r="3" fill="#e5e7eb"/>' : ''}`;
    case 'projector':
      return `
        <rect x="160" y="200" width="480" height="210" rx="26" fill="#f1f5f9" stroke="#94a3b8" stroke-width="5"/>
        <circle cx="270" cy="305" r="62" fill="#0f172a" stroke="#475569" stroke-width="10"/>
        <rect x="420" y="250" width="170" height="20" rx="6" fill="#cbd5e1"/><rect x="420" y="290" width="170" height="20" rx="6" fill="#cbd5e1"/>
        ${view.dent ? '<ellipse cx="560" cy="380" rx="28" ry="12" fill="#cbd5e1" stroke="#64748b" stroke-width="3"/>' : ''}`;
  }
}

export async function demoImage(view: DemoView, label: string): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="560">
    <rect width="800" height="560" fill="#e2e8f0"/>
    <rect x="0" y="500" width="800" height="60" fill="#cbd5e1"/>
    ${body(view)}
    ${banner(label)}
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}
