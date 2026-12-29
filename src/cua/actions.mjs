const number = { type: "number" }, string = { type: "string" };
function spec(name, properties, description) {
  return { name, description, parameters: {
    type: "object", properties, required: Object.keys(properties), additionalProperties: false,
  } };
}
export const browserActions = [
  spec("click", { x: number, y: number }, "Click a visible control at CSS pixel coordinates."),
  spec("move", { x: number, y: number }, "Move the pointer in CSS pixels."),
  spec("type", { text: string }, "Insert text at the current focus."),
  spec("press", { key: string }, "Press one key or chord such as Enter or Control+a."),
  spec("scroll", { dx: number, dy: number }, "Scroll by a pixel delta."),
];
