import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext.jsx";
import { Layout } from "./components/Layout.jsx";
import { AdminPage } from "./pages/AdminPage.jsx";
import { AuthPage } from "./pages/AuthPage.jsx";
import { MatchPage } from "./pages/MatchPage.jsx";
import "./styles.css";

createRoot(document.getElementById("root")).render(
    <StrictMode>
        <BrowserRouter>
            <AuthProvider>
                <Routes>
                    <Route element={<Layout />}>
                        <Route index element={<MatchPage />} />
                        <Route path="login" element={<AuthPage key="login" mode="login" />} />
                        <Route path="signup" element={<AuthPage key="signup" mode="signup" />} />
                        <Route path="admin" element={<AdminPage />} />
                        <Route path="*" element={<Navigate to="/" replace />} />
                    </Route>
                </Routes>
            </AuthProvider>
        </BrowserRouter>
    </StrictMode>
);
