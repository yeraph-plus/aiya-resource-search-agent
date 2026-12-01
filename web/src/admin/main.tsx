import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import '../index.css';
import { AdminApp } from './App';

void createRoot(document.getElementById('root')!).render(<StrictMode><AdminApp /></StrictMode>);
