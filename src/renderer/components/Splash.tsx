import logo from '../assets/deezer.png';

// Shown while Deezer is still loading, instead of a blank screen.
function Splash(): React.JSX.Element {
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-black">
      <img src={logo} alt="Deezer" className="splash-logo h-32 w-32" />
    </div>
  );
}

export default Splash;
