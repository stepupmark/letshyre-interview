// Options normally arrive as strings ("A. Yes"), but one non-string option used
// to crash the whole question panel. Read the text out of whatever came, and
// select and submit that text, which is what a string option sends.
function optionText(option) {
  if (typeof option === "string") return option;
  if (typeof option === "number" || typeof option === "boolean") return String(option);
  if (option && typeof option === "object") {
    const text = option.text ?? option.label ?? option.option ?? option.value;
    return text === undefined || text === null ? "" : String(text);
  }
  return "";
}

export default function OptionList({ options, selected, onSelect, className = "" }) {
  const items = (Array.isArray(options) ? options : []).map(optionText).filter(Boolean);

  return (
    <div
      className={`flex flex-col gap-3 ${className}`}
      role="radiogroup"
      aria-label="Answer options"
    >
      {items.map((item, index) => {
        const isSelected = selected === item;
        const letter = String.fromCharCode(65 + index);
        const cleanItem = item.replace(/^[A-Za-z][.)]\s*/, "");

        return (
          <div
            key={index}
            role="radio"
            aria-checked={isSelected}
            tabIndex={0}
            onClick={() => onSelect(item)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(item);
              }
            }}
            className={`flex cursor-pointer select-none items-center gap-3 rounded-xl border p-4 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
              isSelected
                ? "border-blue-200 bg-blue-50/50 text-slate-800 shadow-sm"
                : "border-slate-100 bg-slate-50/50 text-slate-600 hover:bg-slate-100/50"
            }`}
          >
            <div className="flex-shrink-0">
              {isSelected ? (
                <div className="flex h-5 w-5 items-center justify-center rounded-full border-2 border-blue-500">
                  <div className="h-2.5 w-2.5 rounded-full bg-blue-500" />
                </div>
              ) : (
                <div className="h-5 w-5 rounded-full border-2 border-slate-300 bg-white" />
              )}
            </div>
            <span className="text-[15px]">
              {letter}. {cleanItem}
            </span>
          </div>
        );
      })}
    </div>
  );
}
