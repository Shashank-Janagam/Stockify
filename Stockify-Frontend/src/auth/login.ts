import { GoogleAuthProvider, signInWithPopup, signInWithCredential, signInWithEmailAndPassword, createUserWithEmailAndPassword, signInWithCustomToken, signOut } from "firebase/auth"
import { fetchSignInMethodsForEmail } from "firebase/auth";
import {auth} from "../firebase";


export async function loginWithGoogle(){
    const provider=new GoogleAuthProvider();
    return await  signInWithPopup(auth,provider);
}
export async function loginWithGoogleCredential(idToken: string) {
    const credential = GoogleAuthProvider.credential(idToken);
    return await signInWithCredential(auth, credential);
}
export async function checkEmailExists(email:string):Promise<boolean>{
    const methods=await fetchSignInMethodsForEmail(auth,email);
    return methods.length>0

}

export async function getSignInMethods(email:string):Promise<string[]>{
    const methods=await fetchSignInMethodsForEmail(auth,email);
    return methods;
}
export async function loginWithEmail(
    email:string,password:string){
        return await signInWithEmailAndPassword(auth,email,password);
    }

export async function signupWithEmail(
  email: string,
  password: string
) {
  await createUserWithEmailAndPassword(auth, email, password);
}

export async function loginWithCustomToken(customToken: string) {
    return await signInWithCustomToken(auth, customToken);
}

export async function logout(){
    await signOut(auth);
}

