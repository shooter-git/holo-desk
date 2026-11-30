import { useEffect, useState } from 'react';

/** A QR code as SVG (dark modules on white, with the quiet zone scanners need). */
export function QrCode({ text, size = 196 }: { text: string; size?: number }) {
  // the generator is a file of its own, fetched the first time a code is shown
  const [code, setCode] = useState<{ n: number; d: string } | null>(null);
  useEffect(() => {
    let wanted = true;
    void import('qrcode-generator').then(({ default: qrcode }) => {
      const qr = qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      const n = qr.getModuleCount();
      let d = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
      if (wanted) setCode({ n, d });
    });
    return () => {
      wanted = false;
    };
  }, [text]);
  // its white square holds the place while the generator loads
  if (!code) return <div style={{ width: size, height: size, borderRadius: 10, background: '#fff', flex: 'none' }} />;
  const { n, d } = code;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${n + 8} ${n + 8}`}
      role="img"
      aria-label={`QR code for ${text}`}
      style={{ borderRadius: 10, background: '#fff', flex: 'none' }}
      shapeRendering="crispEdges"
    >
      <path d={d} fill="#0b0d10" />
    </svg>
  );
}
