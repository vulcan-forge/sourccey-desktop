"use client";
import { ToastContainer } from "react-toastify";
import { ToastCloseButton } from "@/utils/toast/ToastComponents";
export const MainLayout = ({ children }: { children: React.ReactNode }) => <>{children}<ToastContainer autoClose={3000} closeOnClick closeButton={ToastCloseButton} theme="dark" /></>;
