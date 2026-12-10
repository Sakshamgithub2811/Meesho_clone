import { API_V1_BASE } from '../../config/apiConfig';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import { loginSuccess, logout } from '../../redux/userSlice';
import { signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
import { auth } from '../../utils/firebase';
import axios from 'axios';
import AuthLayout from '../../components/layout/AuthLayout';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export default function AdminLogin() {
  const navigate = useNavigate();
  const dispatch = useDispatch();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Login form state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register form state
  const [registerName, setRegisterName] = useState('');
  const [registerEmail, setRegisterEmail] = useState('');
  const [registerPassword, setRegisterPassword] = useState('');

  const handleAuth = async (e, isRegistering) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      let userCredential;
      const email = isRegistering ? registerEmail : loginEmail;
      const password = isRegistering ? registerPassword : loginPassword;
      const fullName = isRegistering ? registerName : undefined;

      if (isRegistering) {
        userCredential = await createUserWithEmailAndPassword(auth, email, password);
      } else {
        userCredential = await signInWithEmailAndPassword(auth, email, password);
      }

      const firebaseUser = userCredential.user;
      const idToken = await firebaseUser.getIdToken();

      const endpoint = isRegistering
        ? `${API_V1_BASE}/admin-auth/register`
        : `${API_V1_BASE}/admin-auth/login`;

      const response = await axios.post(
        endpoint,
        {
          firebaseUid: firebaseUser.uid,
          email: firebaseUser.email,
          fullName: fullName
        },
        {
          headers: {
            Authorization: `Bearer ${idToken}`
          }
        }
      );

      if (isRegistering) {
        if (response.data?.isPendingVerification) {
          await signOut(auth).catch(() => {});
          localStorage.removeItem('adminToken');
          dispatch(logout());
          toast.info('Admin registered successfully! Awaiting Master Admin verification.');
          setError('Registration successful! Your account is pending verification and role assignment by the Master Admin. You will be able to log in once approved.');
          return;
        }
        toast.success(response.data?.message || 'Master Admin registered successfully!');
      } else {
        toast.success('Welcome back, Admin!');
      }

      const sessionToken = response.data?.token || idToken;
      if (sessionToken) {
        const oldAdminToken = localStorage.getItem('adminToken');
        if (oldAdminToken && localStorage.getItem('token') === oldAdminToken) localStorage.removeItem('token');
        localStorage.setItem('adminToken', sessionToken);
      }

      dispatch(loginSuccess(response.data.user));
      navigate('/admin');

    } catch (err) {
      console.error(err);
      await signOut(auth).catch(() => {});
      localStorage.removeItem('adminToken');
      dispatch(logout());
      if (err.response?.data?.code === 'ACCOUNT_PENDING_VERIFICATION') {
        setError(err.response.data.error || 'Aapka admin account abhi verify nahi hua hai. Kripya Master Admin se account verify aur role assign karwayein.');
        toast.warning('Account Pending Verification: Super Admin approval required.');
      } else if (err.response?.data?.code === 'ACCOUNT_DEACTIVATED') {
        setError(err.response.data.error || 'Aapka admin account inactive hai.');
        toast.error('Account Deactivated');
      } else if (err.code === 'auth/email-already-in-use') {
        setError('Email is already registered.');
      } else if (err.code === 'auth/user-not-found' || err.code === 'auth/wrong-password') {
        setError('Invalid Login Credentials!');
      } else {
        setError(err.response?.data?.error || err.message || 'Authentication failed.');
      }
    } finally {
      setLoading(false);
    }
  };

  const loginForm = (
    <form onSubmit={(e) => handleAuth(e, false)} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="login-email">Admin Email</Label>
        <Input 
          id="login-email" 
          type="email" 
          placeholder="admin@mshoppy.com" 
          value={loginEmail}
          onChange={(e) => setLoginEmail(e.target.value)}
          required 
          className="h-12 px-4 text-base rounded-xl focus-visible:ring-[#b7004d]/30"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="login-password">Password</Label>
        <Input 
          id="login-password" 
          type="password" 
          placeholder="••••••••" 
          value={loginPassword}
          onChange={(e) => setLoginPassword(e.target.value)}
          required 
          className="h-12 px-4 text-base rounded-xl focus-visible:ring-[#b7004d]/30"
        />
        <div className="flex justify-end pt-1">
          <button 
            type="button" 
            onClick={() => navigate('/forgot-password?from=/admin-login')} 
            className="text-xs font-bold text-[#b7004d] hover:underline cursor-pointer"
          >
            Forgot Password?
          </button>
        </div>
      </div>
      {error && !loading && <p className="text-xs text-red-600 font-semibold text-center">{error}</p>}
      <Button type="submit" disabled={loading} className="w-full bg-[#b7004d] hover:bg-[#ff7293] text-white rounded-xl py-5 shadow-md">
        {loading ? 'Logging in...' : 'Secure Login'}
      </Button>
    </form>
  );

  const registerForm = (
    <form onSubmit={(e) => handleAuth(e, true)} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="register-name">Full Name</Label>
        <Input 
          id="register-name" 
          type="text" 
          placeholder="Your Full Name" 
          value={registerName}
          onChange={(e) => setRegisterName(e.target.value)}
          required 
          className="h-12 px-4 text-base rounded-xl focus-visible:ring-[#b7004d]/30"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="register-email">Admin Email</Label>
        <Input 
          id="register-email" 
          type="email" 
          placeholder="admin@mshoppy.com" 
          value={registerEmail}
          onChange={(e) => setRegisterEmail(e.target.value)}
          required 
          className="h-12 px-4 text-base rounded-xl focus-visible:ring-[#b7004d]/30"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="register-password">Password</Label>
        <Input 
          id="register-password" 
          type="password" 
          placeholder="••••••••" 
          value={registerPassword}
          onChange={(e) => setRegisterPassword(e.target.value)}
          required 
          className="h-12 px-4 text-base rounded-xl focus-visible:ring-[#b7004d]/30"
        />
      </div>
      {error && !loading && <p className="text-xs text-red-600 font-semibold text-center">{error}</p>}
      <Button type="submit" disabled={loading} className="w-full bg-[#b7004d] hover:bg-[#ff7293] text-white rounded-xl py-5 shadow-md">
        {loading ? 'Registering...' : 'Register & Enter'}
      </Button>
    </form>
  );

  return (
    <AuthLayout
      title="Admin Access"
      subtitle="Secure portal for authorized personnel"
      roleName="ADMIN"
      loginContent={loginForm}
      registerContent={registerForm}
    />
  );
}
