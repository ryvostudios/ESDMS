import { BrowserRouter } from "react-router-dom";
import { AuthProvider } from "./core/auth/AuthContext.jsx";
import { AppRoutes } from "./app/routing/AppRoutes.jsx";
import { StepUpProvider } from "./modules/security/StepUpProvider.jsx";
import { CompanyThemeProvider } from "./modules/cms/CompanyThemeProvider.jsx";

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <StepUpProvider>
          <CompanyThemeProvider><AppRoutes /></CompanyThemeProvider>
        </StepUpProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
