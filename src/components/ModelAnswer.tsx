/** What the model wrote when it could not become a draft. It has been paid for, so the player can still copy it. */
export function ModelAnswer({ text }: { text: string }) {
  return (
    <details className="model-answer">
      <summary>Show what the model wrote</summary>
      <textarea readOnly rows={8} aria-label="What the model wrote" value={text} onFocus={(e) => e.currentTarget.select()} />
    </details>
  );
}
