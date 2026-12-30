// Renders the saved contract wording with headings and paragraphs.
// The approved words stay the same. Blank signature and initial lines become the fields beside them.

function isHeading(line) {
  return /^\d+\.\s/.test(line) || line === "Signatures" || line === "MASTER DUMPSTER SERVICE AGREEMENT";
}

function isBlankLine(line) {
  return /_{4,}/.test(line);
}

export default function ContractRead({ wording, initials11, initials12, onInitials11, onInitials12, companyInitials, onCompanyInitials, customerSigned }) {
  const lines = String(wording || "").split("\n");
  return (
    <article className="contract-read">
      {lines.map((line, index) => {
        if (!line.trim()) return <div key={index} className="contract-gap" />;
        if (isBlankLine(line) && /Customer initials/.test(line) && /Company initials/.test(line)) {
          return (
            <div key={index} className="contract-initials">
              <label>Customer initials
                {onInitials11 ? <input value={initials11 || ""} onChange={(e) => onInitials11(e.target.value)} maxLength={6} autoCapitalize="characters" required /> : <strong>{initials11 || "—"}</strong>}
              </label>
              <label>Company initials
                {onCompanyInitials ? <input value={companyInitials || ""} onChange={(e) => onCompanyInitials(e.target.value)} maxLength={6} autoCapitalize="characters" required /> : <strong>{companyInitials || (customerSigned ? "Needed" : "—")}</strong>}
              </label>
            </div>
          );
        }
        if (isBlankLine(line) && /Customer initials/.test(line)) {
          return (
            <div key={index} className="contract-initials">
              <label>Customer initials
                {onInitials12 ? <input value={initials12 || ""} onChange={(e) => onInitials12(e.target.value)} maxLength={6} autoCapitalize="characters" required /> : <strong>{initials12 || "—"}</strong>}
              </label>
            </div>
          );
        }
        if (isBlankLine(line)) {
          return <p key={index} className="contract-sign-line">{line.replace(/_{2,}/g, "").replace(/\s+/g, " ").trim()}</p>;
        }
        if (index === 0 || isHeading(line)) return <h2 key={index}>{line}</h2>;
        return <p key={index}>{line}</p>;
      })}
    </article>
  );
}
