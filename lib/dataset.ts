// The official Twiggy Genie dataset (v1), bundled so a fresh database can seed itself.
import restaurants from '../data/restaurants.json';
import dishes from '../data/dishes.json';

export const dataset = () => ({ restaurants, dishes });
