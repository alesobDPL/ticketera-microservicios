import { randomInt } from 'node:crypto';

const animals = ['Puma', 'Zorro', 'Cóndor', 'Huemul', 'Guanaco', 'Lobo'];
const colors = ['Turquesa', 'Azul', 'Violeta', 'Verde', 'Coral', 'Carmesí'];

export function guestName(): string {
  return `${animals[randomInt(animals.length)]} ${colors[randomInt(colors.length)]}`;
}
