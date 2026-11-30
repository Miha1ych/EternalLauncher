import mihalych from '../assets/authors/mihalych.png';
import thewolf1k from '../assets/authors/thewolf1k.png';
import claude from '../assets/authors/claude.png';

const rosters = import.meta.glob('../assets/authors/supporters-local/roster.json', { eager: true, import: 'default' });
const skins = import.meta.glob('../assets/authors/supporters-local/*.png', { eager: true, import: 'default' });
const roster = rosters['../assets/authors/supporters-local/roster.json'] ?? [];

export const SUPPORTERS = roster.map(({ name, file }) => ({
  name,
  skin: skins[`../assets/authors/supporters-local/${file}.png`]
    ?? skins['../assets/authors/supporters-local/placeholder.png'],
}));

export const AUTHORS = [
  { name: 'Михалыч', skin: mihalych, telegramUrl: 'https://t.me/m1halychh' },
  { name: 'TheWolf1k', skin: thewolf1k },
  { name: 'Claude', skin: claude },
];
