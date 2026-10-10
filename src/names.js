// Names for new accounts in the style Rec Room gave its junior players: an adjective and an animal,
// like SwiftKoala4821. Players can change theirs in the game, and admins in the panel.
const ADJECTIVES = [
	'Swift', 'Brave', 'Clever', 'Happy', 'Lucky', 'Sunny', 'Mighty', 'Gentle', 'Jolly', 'Zippy', 'Fuzzy', 'Bouncy',
	'Sneaky', 'Cosmic', 'Turbo', 'Sparkly', 'Chill', 'Witty', 'Bold', 'Calm', 'Cheery', 'Dizzy', 'Eager', 'Fancy',
	'Fluffy', 'Giant', 'Groovy', 'Hasty', 'Humble', 'Jumpy', 'Kind', 'Lively', 'Merry', 'Nifty', 'Plucky', 'Proud',
	'Quick', 'Quiet', 'Rapid', 'Rusty', 'Silly', 'Sleepy', 'Snappy', 'Speedy', 'Spicy', 'Steady', 'Sturdy', 'Super',
	'Tiny', 'Wild', 'Wise', 'Zesty', 'Breezy', 'Crafty', 'Daring', 'Frosty', 'Golden', 'Mellow', 'Noble', 'Rowdy',
]
const ANIMALS = [
	'Koala', 'Otter', 'Panda', 'Falcon', 'Tiger', 'Badger', 'Beaver', 'Bunny', 'Cheetah', 'Dolphin', 'Eagle', 'Ferret',
	'Fox', 'Gecko', 'Giraffe', 'Hamster', 'Hedgehog', 'Hippo', 'Jaguar', 'Kitten', 'Lemur', 'Lion', 'Llama', 'Lynx',
	'Moose', 'Narwhal', 'Ocelot', 'Owl', 'Panther', 'Parrot', 'Penguin', 'Puffin', 'Puppy', 'Quokka', 'Rabbit', 'Raccoon',
	'Raven', 'Seal', 'Shark', 'Sloth', 'Squid', 'Squirrel', 'Swan', 'Toucan', 'Turtle', 'Walrus', 'Weasel', 'Whale',
	'Wolf', 'Wombat', 'Yak', 'Zebra', 'Alpaca', 'Bison', 'Corgi', 'Duckling', 'Lobster', 'Mantis', 'Pelican', 'Tapir',
]

const pick = (list) => list[Math.floor(Math.random() * list.length)]

/** A name nobody has yet, like SwiftKoala4821. `taken(name)` says whether one is in use. */
export function juniorName(taken) {
	for (let digits = 4; ; digits++) {
		for (let i = 0; i < 50; i++) {
			const number = String(Math.floor(Math.random() * 10 ** digits)).padStart(digits, '0')
			const name = pick(ADJECTIVES) + pick(ANIMALS) + number
			if (!taken(name)) return name
		}
	}
}
