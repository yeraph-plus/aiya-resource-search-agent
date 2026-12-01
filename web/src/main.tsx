import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import './index.css';
import { UserApp } from './user/App';

void createRoot(document.getElementById('root')!).render(<StrictMode><UserApp /></StrictMode>);
