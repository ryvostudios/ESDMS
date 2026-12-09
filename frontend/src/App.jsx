import { BrowserRouter } from "react-router-dom";
import { AuthProvider } from "./core/auth/AuthContext.jsx";
import { AppRoutes } from "./app/routing/AppRoutes.jsx";
import { StepUpProvider } from "./modules/security/StepUpProvider.jsx";

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <StepUpProvider>
          <AppRoutes />
        </StepUpProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
