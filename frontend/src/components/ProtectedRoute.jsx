import { useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { auth } from '../utils/firebase';
import { evaluateProtectedRouteAccess, hasAnyPortalUserHint } from '../utils/routeAccess';
import KycGateLockScreen from './common/KycGateLockScreen';

const ProtectedRoute = ({
  children,
  role,
  allowedRoles,
  requiresKyc = false,
  featureName,
  redirectTo,
}) => {
  const location = useLocation();
  const { currentUser, isAuthenticated: isReduxAuth } = useSelector((state) => state?.user || {});
  const isReduxHydrating = useSelector((state) => state?._persist?.rehydrated === false);

  const [asyncAuth, setAsyncAuth] = useState({
    settled: typeof auth?.authStateReady !== 'function',
    token: '',
    firebaseUser: null,
  });

  // First evaluate synchronously with whatever Redux / localStorage / settled Firebase token is available
  const syncDecision = evaluateProtectedRouteAccess({
    role,
    allowedRoles,
    requiresKyc,
    redirectTo,
    pathname: location.pathname,
    search: location.search,
    reduxUser: currentUser,
    isReduxAuth,
    isHydrating: isReduxHydrating,
    asyncToken: asyncAuth.token,
    firebaseUser: asyncAuth.firebaseUser,
  });

  const shouldWaitForFirebase =
    !asyncAuth.settled &&
    !syncDecision.allowed &&
    !syncDecision.requiresKycBlock &&
    syncDecision.reason !== 'ROLE_MISMATCH' &&
    typeof auth?.authStateReady === 'function' &&
    hasAnyPortalUserHint({ reduxUser: currentUser, isReduxAuth });

  useEffect(() => {
    if (!shouldWaitForFirebase) return undefined;

    let cancelled = false;
    const waitFirebaseReady = Promise.race([
      auth.authStateReady().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);

    waitFirebaseReady
      .then(async () => {
        const fbUser = auth?.currentUser || null;
        const fbToken = fbUser ? await fbUser.getIdToken().catch(() => '') : '';
        return {
          token: fbToken || '',
          firebaseUser: fbUser ? { uid: fbUser.uid, email: fbUser.email || '' } : null,
        };
      })
      .then((resolved) => {
        if (!cancelled) {
          setAsyncAuth({
            settled: true,
            token: resolved.token,
            firebaseUser: resolved.firebaseUser,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [shouldWaitForFirebase]);

  const decision = shouldWaitForFirebase
    ? evaluateProtectedRouteAccess({
        role,
        allowedRoles,
        requiresKyc,
        redirectTo,
        pathname: location.pathname,
        search: location.search,
        reduxUser: currentUser,
        isReduxAuth,
        isHydrating: true,
        asyncToken: asyncAuth.token,
        firebaseUser: asyncAuth.firebaseUser,
      })
    : syncDecision;

  if (decision.isLoading) {
    return (
      <div
        className="min-h-[60vh] flex items-center justify-center p-6"
        role="status"
        aria-label="Verifying authentication"
      >
        <div className="flex flex-col items-center gap-3 text-slate-500">
          <div className="w-8 h-8 border-3 border-[#b7004d] border-t-transparent rounded-full animate-spin" />
          <span className="text-xs font-semibold tracking-wide">Verifying secure access...</span>
        </div>
      </div>
    );
  }

  if (decision.requiresKycBlock) {
    return <KycGateLockScreen featureName={featureName} />;
  }

  if (!decision.allowed) {
    return <Navigate to={decision.redirectTo || '/login'} replace />;
  }

  return children ? children : <Outlet />;
};

export default ProtectedRoute;
