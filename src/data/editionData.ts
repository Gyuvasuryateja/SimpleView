import { CategoryId, IndianLanguageId } from '../types/news';

export const INDIAN_LANGUAGE_OPTIONS: {
  id: IndianLanguageId;
  name: string;
  nativeName: string;
}[] = [
  { id: 'en', name: 'English', nativeName: 'English' },
  { id: 'hi', name: 'Hindi', nativeName: 'हिन्दी' },
  { id: 'te', name: 'Telugu', nativeName: 'తెలుగు' },
  { id: 'ta', name: 'Tamil', nativeName: 'தமிழ்' },
  { id: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ' },
  { id: 'ml', name: 'Malayalam', nativeName: 'മലയാളം' },
  { id: 'mr', name: 'Marathi', nativeName: 'मराठी' },
  { id: 'bn', name: 'Bengali', nativeName: 'বাংলা' },
  { id: 'gu', name: 'Gujarati', nativeName: 'ગુજરાતી' },
];

export const INDIAN_CATEGORIES: { id: CategoryId; label: string }[] = [
  { id: 'all', label: 'All Editions' },
  { id: 'national', label: 'National & Policy' },
  { id: 'economy', label: 'Economy & Markets' },
  { id: 'climate', label: 'Environment & Energy' },
  { id: 'tech', label: 'Tech & Science' },
];

export const INDIAN_WATCHLIST_TOPICS: {
  id: Exclude<CategoryId, 'all'>;
  label: string;
}[] = [
  { id: 'national', label: 'National & Policy' },
  { id: 'economy', label: 'Economy & Markets' },
  { id: 'climate', label: 'Environment & Energy' },
  { id: 'tech', label: 'Tech & Science' },
];
