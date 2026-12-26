import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import '@fontsource-variable/manrope';
import Manicure from './pages/Manicure';
createRoot(document.getElementById('root')!).render(<StrictMode><Manicure/></StrictMode>);
