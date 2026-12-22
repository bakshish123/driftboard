import { useSignal } from '../signal.ts';
import { BoardPage } from './BoardPage.tsx';
import { Home } from './Home.tsx';
import { route as routeSignal } from './route.ts';

export function App() {
  const route = useSignal(routeSignal);
  if (route.page === 'home') return <Home />;
  if (route.page === 'stress') return <BoardPage key={`stress-${route.shapes}`} board={`stress-test-${route.shapes}`} stress={route.shapes} />;
  return <BoardPage key={route.id} board={route.id} sample={route.sample} />;
}
