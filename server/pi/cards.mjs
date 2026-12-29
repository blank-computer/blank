export const cardText = (c, message) => String(message?.text ?? '').slice(...(c.at ?? [0]));
