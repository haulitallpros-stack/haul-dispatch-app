import { useEffect, useRef, useState } from "react";

// Finger / stylus signature. Calls onChange(pngDataUrl) once there is a real stroke, onChange(null) when cleared.
export default function SignaturePad({ onChange, label = "Sign here with your finger", height = 150, name }) {
  const canvas = useRef(null);
  const state = useRef({ drawing: false, last: null, length: 0 });
  const [signed, setSigned] = useState(false);

  useEffect(() => {
    const el = canvas.current;
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const width = el.clientWidth || 300;
    el.width = Math.round(width * ratio);
    el.height = Math.round(height * ratio);
    const ctx = el.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#231f20";
  }, [height]);

  function point(event) {
    const rect = canvas.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function down(event) {
    event.preventDefault();
    canvas.current.setPointerCapture?.(event.pointerId);
    const p = point(event);
    state.current = { drawing: true, last: p, length: state.current.length };
    const ctx = canvas.current.getContext("2d");
    ctx.beginPath();
    ctx.arc(p.x, p.y, 1.3, 0, Math.PI * 2);
    ctx.fillStyle = "#231f20";
    ctx.fill();
  }
  function move(event) {
    if (!state.current.drawing) return;
    event.preventDefault();
    const p = point(event);
    const last = state.current.last;
    const ctx = canvas.current.getContext("2d");
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    state.current.length += Math.hypot(p.x - last.x, p.y - last.y);
    state.current.last = p;
  }
  function up() {
    if (!state.current.drawing) return;
    state.current.drawing = false;
    if (state.current.length > 25) {
      setSigned(true);
      onChange?.(canvas.current.toDataURL("image/png"));
    }
  }
  function clear() {
    const el = canvas.current;
    const ctx = el.getContext("2d");
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, el.width, el.height);
    ctx.restore();
    state.current = { drawing: false, last: null, length: 0 };
    setSigned(false);
    onChange?.(null);
  }

  return (
    <div className="sigpad">
      <div className="sigpad-label"><span>{label}</span>{signed ? <span className="sigpad-ok">Signed</span> : null}</div>
      <canvas
        ref={canvas}
        className={signed ? "sigpad-canvas signed" : "sigpad-canvas"}
        style={{ height }}
        aria-label={label}
        data-testid={name}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={up}
      />
      <div className="sigpad-foot"><span className="muted">{signed ? "Your signature is saved with this report." : "Draw your signature in the box."}</span><button type="button" className="btn tiny secondary" onClick={clear}>Clear</button></div>
    </div>
  );
}
