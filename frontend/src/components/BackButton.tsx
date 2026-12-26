import { ArrowLeft } from 'lucide-react';
import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

const NAV_STACK_KEY = 'uchpos-nav-stack';

function pushPath(pathname: string) {
  try {
    const stack: string[] = JSON.parse(sessionStorage.getItem(NAV_STACK_KEY) ?? '[]');
    if (stack[stack.length - 1] !== pathname) stack.push(pathname);
    sessionStorage.setItem(NAV_STACK_KEY, JSON.stringify(stack.slice(-20)));
  } catch {
    /* session storage unavailable — back button degrades to dashboard */
  }
}

export function BackButton() {
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    pushPath(location.pathname);
  }, [location.pathname]);

  function goBack() {
    try {
      const stack: string[] = JSON.parse(sessionStorage.getItem(NAV_STACK_KEY) ?? '[]');
      const index = stack[stack.length - 1] === location.pathname ? stack.length - 2 : stack.length - 1;
      if (index >= 0) {
        navigate(stack[index]);
        return;
      }
    } catch {
      /* fall back to dashboard */
    }
    navigate('/');
  }

  return (
    <button
      type="button"
      onClick={goBack}
      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-200"
      aria-label="Go back"
      title="Go back"
    >
      <ArrowLeft className="h-5 w-5" />
    </button>
  );
}