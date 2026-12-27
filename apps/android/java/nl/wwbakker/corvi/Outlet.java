package nl.wwbakker.corvi;

/** Where something that comes one after another, each with a number, tells the app of itself. The app
 * drops what an earlier one still says. */
interface Outlet {
    void tell(int event, int number, byte[] data);
}
